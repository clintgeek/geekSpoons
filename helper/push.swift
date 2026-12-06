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

// ---------------------------------------------------------------- who the owner is
// EventKit's isCurrentUser cannot be trusted on this Exchange account: measured
// over 296 events it flagged ten different addresses, 38 times out of 44 on
// somebody else, and never on an organiser. So the owner is found by address:
// GEEKSPOONS_OWNER_EMAILS in .env (comma separated) is the recommended setup.
// Without it, the fallback is the one address that is on nearly every event
// in the whole 45-day query and far ahead of the next; a quiet stretch can
// leave that undecided, which is reported, not guessed.
var ownerEmails = Set<String>()
func learnOwner(from events: [EKEvent]) {
    if let fixed = envValue("GEEKSPOONS_OWNER_EMAILS") {
        ownerEmails = Set(fixed.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty })
        ownerKnown = !ownerEmails.isEmpty
        return
    }
    var seen: [String: Int] = [:], n = 0
    for e in events {
        var here = Set((e.attendees ?? []).compactMap(email))
        if let o = e.organizer.flatMap(email) { here.insert(o) }
        if here.isEmpty { continue }
        n += 1
        for m in here { seen[m, default: 0] += 1 }
    }
    let ranked = seen.sorted { $0.value > $1.value }
    guard n >= 10, let top = ranked.first, Double(top.value) >= 0.8 * Double(n),
          ranked.count < 2 || Double(top.value) >= 1.5 * Double(ranked[1].value) else {
        ownerEmails = []
        // Without the owner, "declined by me" cannot be applied. Say so where it will be seen.
        ownerKnown = n == 0
        if n > 0 { noteOwner("owner address unknown: set GEEKSPOONS_OWNER_EMAILS in .env") }
        return
    }
    ownerEmails = [top.key]
    ownerKnown = true
}
var ownerKnown = true
var lastOwnerNote = ""
func noteOwner(_ s: String) { if s != lastOwnerNote { lastOwnerNote = s; log(s) } }
func isOwner(_ p: EKParticipant) -> Bool { email(p).map { ownerEmails.contains($0) } ?? false }

// ---------------------------------------------------------------- identity
/// seriesKey, version 1. The exact recipe, so another implementation can match it:
///   title:  Unicode NFC, lowercased, every run of whitespace collapsed to one
///           space, leading and trailing whitespace removed
///   then    "|"
///   then    the organiser's email address, lowercased ("" if there is none)
///   UTF-8, SHA-256, the first 8 bytes as 16 lowercase hex characters
/// It is a secondary grouping (a re-created series, a renamed copy); seriesId
/// is the primary one.
func canonicalTitle(_ t: String) -> String {
    return t.precomposedStringWithCanonicalMapping.lowercased()
        .components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
}
func seriesKey(_ e: EKEvent) -> String {
    let basis = canonicalTitle(e.title ?? "") + "|" + (e.organizer.flatMap(email) ?? "")
    return SHA256.hash(data: Data(basis.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
}

/// Exchange gives an ordinary occurrence the series' identifier (a UUID), and
/// a moved or edited occurrence that same UUID plus "/RID=<n>". So the series
/// is the part before the slash, and a detached occurrence is not lost.
///   seriesId    the series UUID, for any occurrence of a recurring meeting,
///               detached or not; null for a one-off
///   occurrence  the slot this occurrence originally had (it survives a move)
///   id          seriesId + ":" + occurrence for a recurring meeting, so it
///               does not change when the occurrence is edited; the item's
///               own identifier + ":" + start for a one-off
func identity(_ e: EKEvent) -> [String: Any] {
    let ext = e.calendarItemExternalIdentifier ?? e.calendarItemIdentifier
    // Only the exact "/RID=<digits>" suffix is removed. Any other identifier,
    // slash or not, is left whole.
    let base = ext.replacingOccurrences(of: "/RID=[0-9]+$", with: "", options: .regularExpression)
    let recurring = e.hasRecurrenceRules || e.isDetached
    let slot = iso.string(from: e.occurrenceDate ?? e.startDate)
    return [
        "id": (recurring ? base : ext) + ":" + slot,
        "seriesId": recurring ? base : NSNull(),
        "seriesKey": seriesKey(e),
        "detached": e.isDetached,
        "occurrence": slot,
    ]
}

/// The owner's own answer: his participant record (found by address), else
/// being the organiser, else the event's availability.
func ownResponse(_ e: EKEvent) -> String {
    if let me = (e.attendees ?? []).first(where: isOwner) {
        switch me.participantStatus {
        case .accepted: return "accepted"
        case .tentative: return "tentative"
        default: break          // pending, in process, unknown: see what the calendar shows
        }
    }
    if e.organizer.map(isOwner) == true { return "accepted" }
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
    // Join links stay on the Mac. They can carry a meeting id and passcode,
    // and nothing on the server needs them. The same goes for a link typed
    // into the location field.
    d.removeValue(forKey: "joinURL")
    d["response"] = ownResponse(e)
    d["calendar"] = e.calendar.title
    if let raw = e.location {
        let loc = raw.replacingOccurrences(of: "[A-Za-z][A-Za-z0-9+.-]*://\\S+", with: "", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ";,<>")))
        if !loc.isEmpty { d["location"] = loc }
    }
    if let o = e.organizer {
        var org: [String: Any] = ["name": personName(o)]
        if let m = email(o) { org["email"] = m }
        d["organizer"] = org
    }
    // A fixed order, so a truncated list is the same slice every time: the
    // owner, then everyone else by address.
    let people = (e.attendees ?? []).filter { $0.participantType != .room && $0.participantType != .resource }
        .sorted { a, b in
            let (am, bm) = (isOwner(a), isOwner(b))
            if am != bm { return am }
            return (email(a) ?? "~" + personName(a)) < (email(b) ?? "~" + personName(b))
        }
    // A company-wide invite can carry hundreds of names. Send the first
    // MAX_ATTENDEES and say so; people.count keeps the true number.
    if people.count > MAX_ATTENDEES { d["attendeesTruncated"] = true }
    d["attendees"] = people.prefix(MAX_ATTENDEES).map { p -> [String: Any] in
        var a: [String: Any] = ["name": personName(p), "status": statusName(p.participantStatus)]
        if let m = email(p) { a["email"] = m }
        if isOwner(p) { a["me"] = true }
        return a
    }
    return d
}

// ---------------------------------------------------------------- the push
// What happened last, for the dashboard: calendar.json carries it as "sync".
var syncState = "off", syncCode = 0, syncAt: Date?, syncOkAt: Date?
func syncStatus() -> [String: Any] {
    var s: [String: Any] = ["state": syncState, "code": syncCode, "ownerKnown": ownerKnown]
    if let a = syncAt { s["at"] = iso.string(from: a) }
    if let o = syncOkAt { s["okAt"] = iso.string(from: o) }
    return s
}
// A refusal that will not fix itself is not retried every three minutes.
//   401, 403       wait HOLD_LONG, or until the token in .env changes
//   400, 413       wait HOLD_LONG, or until the events themselves change
//   429            wait HOLD_SHORT
//   5xx, no answer the next tick
let HOLD_LONG = 30.0 * 60, HOLD_SHORT = 15.0 * 60
let MIN_GAP = 30.0
var lastPushAt = Date.distantPast
var trailing: DispatchWorkItem?
var holdUntil: Date?, holdToken = "", holdPrint = ""

var pushInFlight = false
var lastPushNote = ""
func notePush(_ s: String) { if s != lastPushNote { lastPushNote = s; log(s) } }

func push(calendars cals: [EKCalendar]) {
    let now = Date(), cal = Calendar.current
    let from = cal.startOfDay(for: now)
    let to = cal.date(byAdding: .day, value: PUSH_DAYS, to: from)!
    // EventKit's range is inclusive at both ends: it returns a meeting that
    // ends exactly at `from`. The server replaces by strict overlap, so send
    // exactly that: start < to and end > from. There is no cap on the count.
    let events = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: cals))
        .filter { $0.status != .canceled && !declinedByMe($0) && $0.startDate < to && $0.endDate > from }
        .sorted { $0.startDate < $1.startDate }
    let list = events.map(pushEvent)
    let payload: [String: Any] = [
        "source": "hammerspoon",
        "sentAt": iso.string(from: now),
        "timeZone": TimeZone.current.identifier,
        "ownerEmails": ownerEmails.sorted(),
        "seriesKeyVersion": 1,
        "window": ["from": iso.string(from: from), "to": iso.string(from: to)],
        "events": list,
    ]
    guard let body = try? JSONSerialization.data(withJSONObject: payload, options: []) else { return }
    // Kept locally so the shape can be checked without sending anything.
    try? body.write(to: previewFile, options: .atomic)
    try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: previewFile.path)

    guard let urlText = envValue("GEEKSUITE_CALENDAR_URL"), let url = URL(string: urlText), url.scheme == "https",
          let token = envValue("GEEKSUITE_CALENDAR_TOKEN") else {
        syncState = "off"; syncCode = 0
        notePush("push off: GEEKSUITE_CALENDAR_URL (https) and GEEKSUITE_CALENDAR_TOKEN are not both set")
        return
    }
    // Without the owner's address, meetings he declined cannot be filtered
    // out. Do not send a degraded picture: skip, and the dashboard says why.
    if !ownerKnown { notePush("push skipped: owner address unknown"); return }
    // The events alone, sorted, as a fingerprint: has anything changed since a refusal?
    let print = (try? JSONSerialization.data(withJSONObject: list, options: [.sortedKeys])).map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() } ?? ""
    if let until = holdUntil, now < until, token == holdToken, (syncCode == 401 || syncCode == 403 || syncCode == 429 || print == holdPrint) { return }
    holdUntil = nil
    if pushInFlight { return }
    // A burst of calendar changes (a sync landing dozens of edits) must not
    // become a burst of pushes. At most one every MIN_GAP seconds; a change
    // that arrives sooner is sent when the gap is up, with the then-current data.
    let since = now.timeIntervalSince(lastPushAt)
    if since < MIN_GAP {
        if trailing == nil {
            let w = DispatchWorkItem { trailing = nil; push(calendars: cals) }
            trailing = w
            DispatchQueue.main.asyncAfter(deadline: .now() + (MIN_GAP - since), execute: w)
        }
        return
    }
    lastPushAt = now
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
            syncAt = Date()
            if let err = err { syncState = "failed"; syncCode = 0; notePush("push failed: \(err.localizedDescription)"); return }
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            syncCode = code
            if (200..<300).contains(code) { syncState = "ok"; syncOkAt = syncAt; notePush("push ok: HTTP \(code), \(count) events"); return }
            syncState = code >= 500 ? "failed" : "refused"
            if code == 401 || code == 403 || code == 400 || code == 413 { holdUntil = Date().addingTimeInterval(HOLD_LONG) }
            if code == 429 { holdUntil = Date().addingTimeInterval(HOLD_SHORT) }
            holdToken = token; holdPrint = print
            // A 400 names the first bad field (a path such as events[3].start,
            // never meeting content). Log that much and nothing else of the body.
            var why = ""
            if code == 400, let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let e = obj["error"] as? [String: Any], let m = e["message"] as? String { why = ": " + String(m.prefix(160)) }
            notePush("push refused: HTTP \(code)\(why)" + (holdUntil != nil ? " (holding off)" : ""))
        }
    }.resume()
}
