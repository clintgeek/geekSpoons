// GeekSpoons helper: identity for events, and the push to GeekSuite.
//
// The push sends the next few days of the work calendar to a GeekSuite
// endpoint so the tablet can open a note already titled and filled in. The
// shape was agreed with the server side in the shared channel notes.
//
// It is off unless the Mac's .env (~/.hammerspoon/.env, git-ignored) has both
//   GEEKSUITE_CALENDAR_URL     the full endpoint URL
//   GEEKSUITE_CALENDAR_TOKEN   the bearer token
// With either missing nothing is sent. Each push replaces the server's view
// of the window, so a missed or repeated push is harmless and there is no
// queue. The token is never logged.

import CryptoKit
import EventKit
import Foundation

let PUSH_DAYS = 3                 // start of today to start of the day this many days out
let PUSH_TIMEOUT = 20.0
let MAX_ATTENDEES = 50
let envFile = fm.homeDirectoryForCurrentUser.appendingPathComponent(".hammerspoon/.env")
let previewFile = outDir.appendingPathComponent("push-preview.json")

/// One KEY=VALUE from the .env, read fresh each time so a newly placed token
/// is picked up without restarting the helper.
func envValue(_ key: String) -> String? {
    guard let text = try? String(contentsOf: envFile, encoding: .utf8) else { return nil }
    for raw in text.split(whereSeparator: \.isNewline) {
        let line = raw.trimmingCharacters(in: .whitespaces)
        guard line.hasPrefix(key + "=") else { continue }
        var v = String(line.dropFirst(key.count + 1)).trimmingCharacters(in: .whitespaces)
        if v.count >= 2, let f = v.first, f == v.last, f == "\"" || f == "'" { v = String(v.dropFirst().dropLast()) }
        return v.isEmpty ? nil : v
    }
    return nil
}

func email(_ p: EKParticipant) -> String? {
    let s = p.url.absoluteString
    guard s.lowercased().hasPrefix("mailto:") else { return nil }
    let addr = String(s.dropFirst(7)).removingPercentEncoding ?? String(s.dropFirst(7))
    return addr.isEmpty ? nil : addr.lowercased()
}

/// A short hash of title + organiser. A moved or edited occurrence of a
/// recurring meeting loses its series identifier in EventKit, so this is what
/// puts it back with its series.
func seriesKey(_ e: EKEvent) -> String {
    let basis = (e.title ?? "").lowercased().trimmingCharacters(in: .whitespaces) + "|" + (e.organizer.flatMap(email) ?? "")
    return SHA256.hash(data: Data(basis.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
}

/// id          this occurrence: the item's external identifier and the slot it originally had
/// seriesId    the external identifier, for an ordinary occurrence of a recurring meeting only
/// occurrence  the original slot; it does not change when the occurrence is moved
func identity(_ e: EKEvent) -> [String: Any] {
    let ext = e.calendarItemExternalIdentifier ?? e.calendarItemIdentifier
    let slot = iso.string(from: e.occurrenceDate ?? e.startDate)
    return [
        "id": ext + ":" + slot,
        "seriesId": (e.hasRecurrenceRules && !e.isDetached) ? ext : NSNull(),
        "seriesKey": seriesKey(e),
        "detached": e.isDetached,
        "occurrence": slot,
    ]
}

/// The owner's own answer. His participant record is often absent, so fall
/// back to being the organiser, then to the event's availability.
func ownResponse(_ e: EKEvent) -> String {
    if let me = (e.attendees ?? []).first(where: { $0.isCurrentUser }) {
        switch me.participantStatus {
        case .accepted: return "accepted"
        case .tentative, .pending: return "tentative"
        default: break
        }
    }
    if e.organizer?.isCurrentUser == true { return "accepted" }
    switch e.availability {
    case .tentative: return "tentative"
    case .busy, .unavailable: return "accepted"
    default: return "unknown"
    }
}

func statusName(_ s: EKParticipantStatus) -> String {
    switch s {
    case .accepted: return "accepted"
    case .declined: return "declined"
    case .tentative: return "tentative"
    default: return "pending"
    }
}

func pushEvent(_ e: EKEvent) -> [String: Any] {
    var d = describe(e)
    d["response"] = ownResponse(e)
    d["calendar"] = e.calendar.title
    if let loc = e.location?.trimmingCharacters(in: .whitespacesAndNewlines), !loc.isEmpty { d["location"] = loc }
    if let o = e.organizer {
        var org: [String: Any] = ["name": personName(o)]
        if let m = email(o) { org["email"] = m }
        d["organizer"] = org
    }
    let people = (e.attendees ?? []).filter { $0.participantType != .room && $0.participantType != .resource }
    // A company-wide invite can carry hundreds of names. Send the first
    // MAX_ATTENDEES and say so; people.count keeps the true number.
    if people.count > MAX_ATTENDEES { d["attendeesTruncated"] = true }
    d["attendees"] = people.prefix(MAX_ATTENDEES).map { p -> [String: Any] in
        var a: [String: Any] = ["name": personName(p), "status": statusName(p.participantStatus)]
        if let m = email(p) { a["email"] = m }
        if p.isCurrentUser { a["me"] = true }
        return a
    }
    return d
}

var pushInFlight = false
var lastPushNote = ""
func notePush(_ s: String) { if s != lastPushNote { lastPushNote = s; log(s) } }

func push(calendars cals: [EKCalendar]) {
    let now = Date(), cal = Calendar.current
    let from = cal.startOfDay(for: now)
    let to = cal.date(byAdding: .day, value: PUSH_DAYS, to: from)!
    let events = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: cals))
        .filter { $0.status != .canceled && !declinedByMe($0) }
        .sorted { $0.startDate < $1.startDate }
    let payload: [String: Any] = [
        "source": "hammerspoon",
        "sentAt": iso.string(from: now),
        "timeZone": TimeZone.current.identifier,
        "window": ["from": iso.string(from: from), "to": iso.string(from: to)],
        "events": events.map(pushEvent),
    ]
    guard let body = try? JSONSerialization.data(withJSONObject: payload, options: []) else { return }
    // Kept locally so the shape can be checked without sending anything.
    try? body.write(to: previewFile, options: .atomic)
    try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: previewFile.path)

    guard let urlText = envValue("GEEKSUITE_CALENDAR_URL"), let url = URL(string: urlText), url.scheme == "https",
          let token = envValue("GEEKSUITE_CALENDAR_TOKEN") else {
        notePush("push off: GEEKSUITE_CALENDAR_URL (https) and GEEKSUITE_CALENDAR_TOKEN are not both set")
        return
    }
    if pushInFlight { return }
    pushInFlight = true
    var req = URLRequest(url: url, timeoutInterval: PUSH_TIMEOUT)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    req.httpBody = body
    let count = events.count
    URLSession.shared.dataTask(with: req) { data, resp, err in
        DispatchQueue.main.async {
            pushInFlight = false
            if let err = err { notePush("push failed: \(err.localizedDescription)"); return }
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if (200..<300).contains(code) { notePush("push ok: HTTP \(code), \(count) events"); return }
            // A 400 names the first bad field (a path such as events[3].start,
            // never meeting content). Log that much and nothing else of the body.
            var why = ""
            if code == 400, let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let e = obj["error"] as? [String: Any], let m = e["message"] as? String { why = ": " + String(m.prefix(160)) }
            notePush("push refused: HTTP \(code)\(why)")
        }
    }.resume()
}
