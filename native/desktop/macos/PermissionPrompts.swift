import Foundation

// Pure prompt policy: checks never imply grants; only a new local Allow gesture
// calls this policy. One gesture asks for every missing permission (Accessibility,
// then Screen Recording) so the user relaunches at most once; each permission is
// requested once per helper and denial never loops. macOS owns its dialogs and
// any required relaunch. The SCK readiness probe follows once both are granted.
struct PermissionPrompts {
    enum Prompt { case accessibility, screenRecording }
    private var accessibilityRequested = false
    private var screenRecordingRequested = false
    mutating func due(accessibility: Bool, screenRecording: Bool) -> [Prompt] {
        var prompts: [Prompt] = []
        if !accessibility && !accessibilityRequested {
            accessibilityRequested = true
            prompts.append(.accessibility)
        }
        if !screenRecording && !screenRecordingRequested {
            screenRecordingRequested = true
            prompts.append(.screenRecording)
        }
        return prompts
    }
}

// Observation has no desktop authority. A polling gap cancels the one probe;
// late completion cannot revive it or a successor request. OS-owned dialogs
// cannot be dismissed here, and missing access cannot distinguish waiting/denial.
struct PermissionReadiness {
    private(set) var requestId: String?
    private(set) var generation: UInt64 = 0
    private(set) var state = "unavailable"
    private var lastPoll: UInt64 = 0
    private var inFlight: UInt64?
    private var completed: [String: (state: String, at: UInt64)] = [:]
    func status(for id: String) -> String {
        completed[id]?.state ?? (requestId == id ? state : "pending")
    }
    mutating func observe(requestId: String, granted: Bool, now: UInt64) -> UInt64? {
        // A daemon request expires within five minutes. This is only OS setup
        // bookkeeping; the authenticated caller still checks the actual expiry.
        completed = completed.filter { now - $0.value.at < 300000 }
        if !granted {
            completed = completed.filter { $0.value.state != "ready" }
            if state == "pending" { abandon() }
            return nil
        }
        if completed[requestId] != nil { return nil }
        // Do not cancel another user-approved request or launch overlapping OS
        // calls. Cancellation is cooperative: retain a canceled probe until its
        // OS callback returns, even though its result can no longer be used.
        if inFlight != nil {
            if self.requestId == requestId && state == "pending" { lastPoll = now }
            return nil
        }
        self.requestId = requestId; lastPoll = now
        generation += 1; state = "pending"; inFlight = generation
        return generation
    }
    mutating func complete(_ token: UInt64, ready: Bool) {
        guard inFlight == token else { return }
        inFlight = nil
        guard token == generation, state == "pending", let id = requestId else { return }
        state = ready ? "ready" : "unavailable"
        completed[id] = (state, lastPoll)
    }
    private mutating func abandon() {
        if let id = requestId { completed[id] = ("unavailable", lastPoll) }
        generation += 1; state = "unavailable"
    }
    mutating func expire(now: UInt64) -> Bool {
        guard state == "pending", now - lastPoll >= 3000 else { return false }
        abandon()
        return true
    }
}


// Pure ownership policy shared by the native adapter and synthetic policy tests.
// Chromium can take seconds to expose its tree. Keep our readiness transition
// across short foreground samples, without blocking a sample or acquiring input.
final class FigmaAccessibilityReadiness<Owner: Equatable> {
    private struct Lease { let owner: Owner; let changed: Bool; var lastSample: UInt64 }
    private var lease: Lease?
    private let lock = NSLock()
    private let current: () -> Owner?
    private let alive: (Owner) -> Bool
    private let read: (Owner) -> Bool?
    private let settable: (Owner) -> Bool
    private let write: (Owner, Bool) -> Bool
    init(current: @escaping () -> Owner?, alive: @escaping (Owner) -> Bool,
         read: @escaping (Owner) -> Bool?, settable: @escaping (Owner) -> Bool,
         write: @escaping (Owner, Bool) -> Bool) {
        self.current = current; self.alive = alive; self.read = read
        self.settable = settable; self.write = write
    }
    private func restore() {
        guard let held = lease else { return }
        if !held.changed || !alive(held.owner) { lease = nil; return }
        // Do not overwrite an independently changed setting. Never write an
        // unknown original, and retain ownership if restoration cannot complete.
        guard let enabled = read(held.owner) else { return }
        if !enabled { lease = nil; return }
        if write(held.owner, false), read(held.owner) == false { lease = nil }
    }
    private func expired(_ held: Lease, now: UInt64) -> Bool {
        // Calls capture time before taking the lock and can arrive out of order.
        now >= held.lastSample && now - held.lastSample >= 3000
    }
    func observe(_ owner: Owner, now: UInt64) {
        lock.lock(); defer { lock.unlock() }
        if let held = lease, held.owner != owner || current() != owner || expired(held, now: now) { restore() }
        guard current() == owner else { return }
        if let held = lease {
            if held.owner == owner { lease?.lastSample = max(held.lastSample, now) }
            return
        }
        guard let original = read(owner) else { return }
        if original { lease = Lease(owner: owner, changed: false, lastSample: now); return }
        guard settable(owner), current() == owner else { return }
        // Record ownership before the write so even a failed acknowledgement has
        // a restoration path. Unknown/missing attributes never reach this point.
        lease = Lease(owner: owner, changed: true, lastSample: now)
        if !write(owner, true) || current() != owner { restore() }
    }
    func validate(now: UInt64) {
        lock.lock(); defer { lock.unlock() }
        if let held = lease, current() != held.owner || expired(held, now: now) { restore() }
    }
    func retire() { lock.lock(); defer { lock.unlock() }; restore() }
}

// Session-scoped AXManualAccessibility leases for active desktop uiTree calls.
// Enables Chromium/Electron accessibility trees on demand, never disables a
// preexisting assistive-technology setting, and restores owned flips on release.
final class ManualAccessibilityLeases<Pid: Hashable>: @unchecked Sendable {
    private var leases: [Pid: Bool] = [:]
    private let lock = NSLock()
    private let alive: (Pid) -> Bool
    private let read: (Pid) -> Bool?
    private let settable: (Pid) -> Bool
    private let write: (Pid, Bool) -> Bool
    init(alive: @escaping (Pid) -> Bool,
         read: @escaping (Pid) -> Bool?,
         settable: @escaping (Pid) -> Bool,
         write: @escaping (Pid, Bool) -> Bool) {
        self.alive = alive; self.read = read; self.settable = settable; self.write = write
    }
    /// Returns true only when this call flipped AXManualAccessibility from false to true.
    func enable(_ pid: Pid) -> Bool {
        lock.withLock {
            guard let current = read(pid) else { return false }
            if current {
                if leases[pid] == nil { leases[pid] = false }
                return false
            }
            guard settable(pid) else { return false }
            leases[pid] = true
            if !write(pid, true) {
                restoreLocked(pid)
                return false
            }
            return true
        }
    }
    func retireAll() {
        lock.withLock {
            for pid in Array(leases.keys) {
                restoreLocked(pid)
            }
        }
    }
    private func restoreLocked(_ pid: Pid) {
        guard let changed = leases[pid] else { return }
        if !changed || !alive(pid) { leases.removeValue(forKey: pid); return }
        guard let enabled = read(pid) else { return }
        if !enabled { leases.removeValue(forKey: pid); return }
        if write(pid, false), read(pid) == false { leases.removeValue(forKey: pid) }
    }
}

struct TileRect: Equatable, Sendable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

enum TileDiffOutcome: Equatable, Sendable {
    case full(frameId: String)
    case unchanged(frameId: String, diffOf: String)
    case cropped(frameId: String, diffOf: String, rect: TileRect, changedRatio: Double)
    case fallback(frameId: String, diffOf: String?, reason: String, changedRect: TileRect?, changedRatio: Double?)
}

/// Pure 32x32 tile-hash differ with separate bounded capture and stream histories.
/// Capture diffs ("latest") compare only against captureHistory so unobserved
/// background stream ticks cannot mask screen changes or evict capture bases,
/// while explicit diffFrom:<frameId> resolves against both captureHistory and
/// committed streamHistory entries.
struct TileGridDiffer: Sendable {
    static let defaultTileSize = 32
    static let areaThreshold = 0.55

    struct StreamCandidate: Sendable {
        let frameId: String
        let displayId: String
        let width: Int
        let height: Int
        let tileSize: Int
        let cols: Int
        let rows: Int
        let hashes: [UInt64]
        let changedRect: TileRect?
        let changedRatio: Double
    }

    private struct Entry: Sendable {
        let frameId: String
        let displayId: String
        let width: Int
        let height: Int
        let tileSize: Int
        let cols: Int
        let rows: Int
        let hashes: [UInt64]
    }

    private let maxHistory: Int
    private let tileSize: Int
    private var nextSeq: UInt64 = 0
    private var captureHistory: [Entry] = []
    private var streamHistory: [Entry] = []

    init(maxHistory: Int = 8, tileSize: Int = TileGridDiffer.defaultTileSize) {
        self.maxHistory = max(1, maxHistory)
        self.tileSize = max(8, tileSize)
    }

    mutating func clear() {
        captureHistory.removeAll(keepingCapacity: false)
        streamHistory.removeAll(keepingCapacity: false)
    }

    static func hashTiles(
        bytes: UnsafePointer<UInt8>,
        width: Int,
        height: Int,
        bytesPerRow: Int,
        tileSize: Int = defaultTileSize
    ) -> (cols: Int, rows: Int, hashes: [UInt64]) {
        guard width > 0, height > 0, bytesPerRow >= width * 4 else { return (0, 0, []) }
        let ts = max(8, tileSize)
        let cols = (width + ts - 1) / ts
        let rows = (height + ts - 1) / ts
        var hashes = [UInt64](repeating: 0, count: cols * rows)
        for ty in 0..<rows {
            let y0 = ty * ts
            let y1 = min(height, y0 + ts)
            for tx in 0..<cols {
                let x0 = tx * ts
                let x1 = min(width, x0 + ts)
                var h: UInt64 = 14695981039346656037
                var y = y0
                while y < y1 {
                    let rowBase = bytes.advanced(by: y * bytesPerRow)
                    var x = x0
                    while x < x1 {
                        let off = x * 4
                        let px = UInt64(rowBase[off])
                            | (UInt64(rowBase[off + 1]) << 8)
                            | (UInt64(rowBase[off + 2]) << 16)
                            | (UInt64(rowBase[off + 3]) << 24)
                        h ^= px
                        h &*= 1099511628211
                        x += 4
                    }
                    y += 2
                }
                hashes[ty * cols + tx] = h
            }
        }
        return (cols, rows, hashes)
    }

    private mutating func recordCapture(
        displayId: String,
        width: Int,
        height: Int,
        cols: Int,
        rows: Int,
        hashes: [UInt64]
    ) -> String {
        if let last = captureHistory.last,
           last.displayId == displayId,
           last.width == width,
           last.height == height,
           last.cols == cols,
           last.rows == rows,
           last.hashes == hashes {
            return last.frameId
        }
        nextSeq &+= 1
        let frameId = "f-\(nextSeq)"
        captureHistory.append(Entry(
            frameId: frameId,
            displayId: displayId,
            width: width,
            height: height,
            tileSize: tileSize,
            cols: cols,
            rows: rows,
            hashes: hashes
        ))
        if captureHistory.count > maxHistory {
            captureHistory.removeFirst(captureHistory.count - maxHistory)
        }
        return frameId
    }

    private func computeDiff(
        base: Entry,
        width: Int,
        height: Int,
        cols: Int,
        rows: Int,
        hashes: [UInt64]
    ) -> (changed: Bool, rect: TileRect?, ratio: Double) {
        var minTx = cols
        var maxTx = -1
        var minTy = rows
        var maxTy = -1
        var changedCount = 0
        for ty in 0..<rows {
            let rowOff = ty * cols
            for tx in 0..<cols {
                if hashes[rowOff + tx] != base.hashes[rowOff + tx] {
                    changedCount += 1
                    if tx < minTx { minTx = tx }
                    if tx > maxTx { maxTx = tx }
                    if ty < minTy { minTy = ty }
                    if ty > maxTy { maxTy = ty }
                }
            }
        }
        if changedCount == 0 {
            return (false, nil, 0.0)
        }
        let ts = base.tileSize
        let rx = max(0, (minTx - 1) * ts)
        let ry = max(0, (minTy - 1) * ts)
        let rx2 = min(width, (maxTx + 2) * ts)
        let ry2 = min(height, (maxTy + 2) * ts)
        let rect = TileRect(x: rx, y: ry, width: max(1, rx2 - rx), height: max(1, ry2 - ry))
        let totalArea = Double(max(1, width * height))
        let ratio = min(1.0, Double(rect.width * rect.height) / totalArea)
        return (true, rect, ratio)
    }

    mutating func recordAndDiff(
        displayId: String,
        width: Int,
        height: Int,
        cols: Int,
        rows: Int,
        hashes: [UInt64],
        diffFrom: String?,
        diffMode: String = "auto"
    ) -> TileDiffOutcome {
        let resolvedBase: Entry?
        if let diffFrom {
            if diffFrom == "latest" {
                resolvedBase = captureHistory.last(where: { $0.displayId == displayId })
            } else {
                resolvedBase = captureHistory.last(where: { $0.frameId == diffFrom })
                    ?? streamHistory.last(where: { $0.frameId == diffFrom })
            }
        } else {
            resolvedBase = nil
        }

        let frameId = recordCapture(displayId: displayId, width: width, height: height, cols: cols, rows: rows, hashes: hashes)

        guard let diffFrom else {
            return .full(frameId: frameId)
        }
        guard let base = resolvedBase,
              base.displayId == displayId,
              base.width == width,
              base.height == height,
              base.cols == cols,
              base.rows == rows,
              base.hashes.count == hashes.count else {
            return .fallback(frameId: frameId, diffOf: diffFrom == "latest" ? nil : diffFrom, reason: "stale_base", changedRect: nil, changedRatio: nil)
        }

        let diff = computeDiff(base: base, width: width, height: height, cols: cols, rows: rows, hashes: hashes)
        if !diff.changed {
            return .unchanged(frameId: base.frameId, diffOf: base.frameId)
        }
        guard let rect = diff.rect else {
            return .fallback(frameId: frameId, diffOf: base.frameId, reason: "full", changedRect: nil, changedRatio: diff.ratio)
        }
        if diffMode == "skip" {
            return .fallback(frameId: frameId, diffOf: base.frameId, reason: "full", changedRect: rect, changedRatio: diff.ratio)
        }
        if diff.ratio >= Self.areaThreshold {
            return .fallback(frameId: frameId, diffOf: base.frameId, reason: "area_threshold", changedRect: rect, changedRatio: diff.ratio)
        }
        return .cropped(frameId: frameId, diffOf: base.frameId, rect: rect, changedRatio: diff.ratio)
    }

    /// Evaluates whether a background stream tick changed relative to the last
    /// *committed* stream frame without mutating streamHistory. Call
    /// `commitStreamCandidate` only after encoding and stdout write fencing succeed.
    mutating func prepareStreamCandidate(
        displayId: String,
        width: Int,
        height: Int,
        cols: Int,
        rows: Int,
        hashes: [UInt64]
    ) -> StreamCandidate? {
        let prev = streamHistory.last(where: { $0.displayId == displayId })
        if let prev,
           prev.width == width,
           prev.height == height,
           prev.cols == cols,
           prev.rows == rows,
           prev.hashes.count == hashes.count {
            let diff = computeDiff(base: prev, width: width, height: height, cols: cols, rows: rows, hashes: hashes)
            if !diff.changed {
                return nil
            }
            nextSeq &+= 1
            return StreamCandidate(
                frameId: "f-\(nextSeq)",
                displayId: displayId,
                width: width,
                height: height,
                tileSize: tileSize,
                cols: cols,
                rows: rows,
                hashes: hashes,
                changedRect: diff.rect,
                changedRatio: diff.ratio
            )
        }
        nextSeq &+= 1
        return StreamCandidate(
            frameId: "f-\(nextSeq)",
            displayId: displayId,
            width: width,
            height: height,
            tileSize: tileSize,
            cols: cols,
            rows: rows,
            hashes: hashes,
            changedRect: nil,
            changedRatio: 1.0
        )
    }

    /// Commits a previously prepared stream candidate once it is actually written.
    mutating func commitStreamCandidate(_ candidate: StreamCandidate) {
        streamHistory.append(Entry(
            frameId: candidate.frameId,
            displayId: candidate.displayId,
            width: candidate.width,
            height: candidate.height,
            tileSize: candidate.tileSize,
            cols: candidate.cols,
            rows: candidate.rows,
            hashes: candidate.hashes
        ))
        if streamHistory.count > maxHistory {
            streamHistory.removeFirst(streamHistory.count - maxHistory)
        }
    }
}
