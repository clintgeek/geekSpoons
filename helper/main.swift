// GeekSpoons helper.
//
// A small background app that does the things Hammerspoon cannot ask macOS
// for. Hammerspoon has no calendar permission of its own, so this process
// holds it, reads the Mac's calendar store (EventKit) and writes what the
// dashboard needs to a JSON file that calendar.lua reads.
//
// Output: ~/Library/Application Support/GeekSpoons/calendar.json
// It is rewritten when the calendar store changes and once a minute (the
// "current / next" pick moves with the clock even when no event changes).
// The shape matches scripts/calendar_ics.js, plus the fields the published
// feed never had: availability, organizer and attendees.
//
// It also pushes the next few days to GeekSuite when a URL and token are
// set (push.swift). Built and installed by helper/build.sh. Runs as a
// LaunchAgent.

import EventKit
import Foundation

let store = EKEventStore()
let fm = FileManager.default
let outDir = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/GeekSpoons")
let outFile = outDir.appendingPathComponent("calendar.json")
let iso = ISO8601DateFormatter()
// Work calendars only by default: the personal ones are noise on a desk
// display, and a subscribed copy of the same feed would double every meeting.
let allCalendars = CommandLine.arguments.contains("--all-calendars")
let WANTED = 5        // upcoming events beyond today
let HORIZON_DAYS = 45.0
let NEAR_DAYS = 4.0   // days after today sent in full
let MAX_NEAR = 24
let MAX_NAMES = 12

func log(_ s: String) {
    FileHandle.standardError.write((iso.string(from: Date()) + " " + s + "\n").data(using: .utf8)!)
}

func write(_ obj: [String: Any]) {
    var o = obj
    o["generated"] = iso.string(from: Date())
    o["provider"] = "eventkit"
    do {
        try fm.createDirectory(at: outDir, withIntermediateDirectories: true)
        let data = try JSONSerialization.data(withJSONObject: o, options: [])
        try data.write(to: outFile, options: .atomic)
    } catch {
        log("write failed: \(error.localizedDescription)")
    }
}

let urlRegex = try! NSRegularExpression(pattern: "https?://[^\\s<>\\)\\]\"]+")
let joinHosts = ["teams.microsoft.com/l/meetup-join", "teams.live.com/meet", "zoom.us/", "meet.google.com/", "webex.com/"]

func joinURL(_ e: EKEvent) -> String? {
    let text = [e.location, e.url?.absoluteString, e.notes].compactMap { $0 }.joined(separator: "\n")
    let ns = text as NSString
    let all = urlRegex.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range) }
    return all.first(where: { u in joinHosts.contains(where: { u.contains($0) }) }) ?? all.first
}

func meetingType(_ u: String?) -> Any {
    guard let u = u else { return NSNull() }
    if u.contains("teams.microsoft.com") || u.contains("teams.live.com") { return "Teams" }
    if u.contains("meet.google") || u.contains("hangouts.google") { return "Meet" }
    if u.contains("zoom.us") { return "Zoom" }
    if u.contains("webex.") { return "Webex" }
    return "Meeting"
}

func personName(_ p: EKParticipant) -> String {
    if let n = p.name, !n.isEmpty, !n.contains("@") { return n }
    let s = p.url.absoluteString.replacingOccurrences(of: "mailto:", with: "")
    return String(s.split(separator: "@").first ?? Substring(s))
}

func availability(_ e: EKEvent) -> String {
    switch e.availability {
    case .free: return "free"
    case .tentative: return "tentative"
    case .unavailable: return "oof"
    default: return "busy"
    }
}

func describe(_ e: EKEvent) -> [String: Any] {
    let join = joinURL(e)
    let avail = availability(e)
    var d: [String: Any] = [
        "title": e.title ?? "Untitled",
        "start": iso.string(from: e.startDate),
        "end": iso.string(from: e.endDate),
        "duration": Int((e.endDate.timeIntervalSince(e.startDate) / 60).rounded()),
        "allDay": e.isAllDay,
        "source": "Work",
        "meeting": join != nil,
        "meetingType": meetingType(join),
        "joinURL": join ?? NSNull(),
        "availability": avail,
        "free": avail == "free",
        "tentative": avail == "tentative",
    ]
    for (k, v) in identity(e) { d[k] = v }
    if let o = e.organizer { d["organizer"] = personName(o); d["mine"] = isOwner(o) }
    let people = (e.attendees ?? []).filter { $0.participantType != .room && $0.participantType != .resource }
    if !people.isEmpty {
        var acc = 0, dec = 0, tent = 0, pend = 0
        for p in people {
            switch p.participantStatus {
            case .accepted: acc += 1
            case .declined: dec += 1
            case .tentative: tent += 1
            default: pend += 1
            }
        }
        let others = people.filter { !isOwner($0) }
        d["people"] = [
            "count": people.count, "accepted": acc, "declined": dec, "tentative": tent, "pending": pend,
            "names": Array(others.prefix(MAX_NAMES).map(personName)),
        ]
    }
    return d
}

func declinedByMe(_ e: EKEvent) -> Bool {
    return (e.attendees ?? []).contains { isOwner($0) && $0.participantStatus == .declined }
}

func refresh(push doPush: Bool = false) {
    let now = Date()
    let cal = Calendar.current
    let startOfToday = cal.startOfDay(for: now)
    let startOfTomorrow = cal.date(byAdding: .day, value: 1, to: startOfToday)!
    var cals = store.calendars(for: .event)
    if !allCalendars {
        let work = cals.filter { $0.source.sourceType == .exchange }
        if !work.isEmpty { cals = work }
    }
    let pred = store.predicateForEvents(withStart: startOfToday.addingTimeInterval(-86400), end: now.addingTimeInterval(HORIZON_DAYS * 86400), calendars: cals)
    let found = store.events(matching: pred)
    learnOwner(from: found)
    let events = found
        .filter { $0.status != .canceled && !declinedByMe($0) }
        .sorted { $0.startDate < $1.startDate }

    let ongoing: (EKEvent) -> Bool = { $0.startDate <= now && now < $0.endDate }
    let todays = events.filter { ($0.startDate >= startOfToday && $0.startDate < startOfTomorrow) || ongoing($0) }
    // Beyond today: everything in the next few days (so the board can show
    // the shape of tomorrow), and never fewer than WANTED events.
    let later = events.filter { $0.startDate >= startOfTomorrow }
    let soonEnd = startOfTomorrow.addingTimeInterval(NEAR_DAYS * 86400)
    let near = later.filter { $0.startDate < soonEnd }.prefix(MAX_NEAR)
    let future = near.count >= WANTED ? near : later.prefix(WANTED)
    let schedule = (todays + future).map(describe)

    // The meeting in focus: one in progress, else the next one. All-day
    // events and "free" holds never take the spot.
    let real = events.filter { !$0.isAllDay && $0.availability != .free }
    let selected = real.first(where: ongoing) ?? real.first(where: { $0.startDate >= now })
    var out: [String: Any] = selected.map(describe) ?? ["title": "No upcoming events"]
    out["available"] = selected != nil
    out["schedule"] = schedule
    out["sync"] = syncStatus()
    write(out)
    if doPush { push(calendars: cals) }
}

var pending: DispatchWorkItem?
func scheduleRefresh() {
    pending?.cancel()
    let w = DispatchWorkItem { refresh(push: true) }
    pending = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0, execute: w)
}

store.requestFullAccessToEvents { granted, error in
    DispatchQueue.main.async {
        if !granted {
            log("calendar access not granted: \(error?.localizedDescription ?? "denied")")
            write(["available": false, "denied": true, "title": "Calendar access not granted"])
            return
        }
        log("calendar access granted")
        refresh(push: true)
        NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { _ in scheduleRefresh() }
        // The file is rewritten every minute; the push goes every third minute
        // and on every change, so a quiet server means the Mac is away.
        var ticks = 0
        Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in ticks += 1; refresh(push: ticks % 3 == 0) }
    }
}
RunLoop.main.run()
