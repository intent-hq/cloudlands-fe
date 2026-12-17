// Policy tests, not evidence of TCC dialog display or permission attribution.
var prompts = PermissionPrompts()
precondition(prompts.due(accessibility: false, screenRecording: false) == [.accessibility, .screenRecording], "One Allow gesture asks for every missing permission")
precondition(prompts.due(accessibility: false, screenRecording: false).isEmpty, "Denial must never re-prompt")
precondition(prompts.due(accessibility: true, screenRecording: false).isEmpty, "Screen Recording was already requested")
precondition(prompts.due(accessibility: true, screenRecording: true).isEmpty)
precondition(prompts.due(accessibility: false, screenRecording: true).isEmpty, "A revoked permission is not re-prompted by the same helper")
var screenOnly = PermissionPrompts()
precondition(screenOnly.due(accessibility: true, screenRecording: false) == [.screenRecording])
precondition(screenOnly.due(accessibility: false, screenRecording: false) == [.accessibility], "Each permission is requested at most once")
precondition(screenOnly.due(accessibility: false, screenRecording: false).isEmpty)
var accessibilityOnly = PermissionPrompts()
precondition(accessibilityOnly.due(accessibility: false, screenRecording: true) == [.accessibility])
var trusted = PermissionPrompts()
precondition(trusted.due(accessibility: true, screenRecording: true).isEmpty)
print("PASS: one-gesture permission prompt policy; each permission asked once; denial never loops")
var readiness = PermissionReadiness()
precondition(readiness.observe(requestId: "first", granted: false, now: 0) == nil)
let first = readiness.observe(requestId: "first", granted: true, now: 0)!
for tick in 1...20 {
    precondition(readiness.observe(requestId: "first", granted: true, now: UInt64(tick * 1000)) == nil)
    precondition(!readiness.expire(now: UInt64(tick * 1000)))
    precondition(readiness.state == "pending")
}
readiness.complete(first, ready: true)
precondition(readiness.state == "ready")
let second = readiness.observe(requestId: "second", granted: true, now: 21000)!
readiness.complete(first, ready: true)
precondition(readiness.state == "pending")
precondition(readiness.expire(now: 24000))
readiness.complete(second, ready: true)
precondition(readiness.state == "unavailable")
precondition(readiness.observe(requestId: "second", granted: true, now: 25000) == nil)
let third = readiness.observe(requestId: "third", granted: true, now: 26000)!
precondition(readiness.observe(requestId: "third", granted: false, now: 27000) == nil)
readiness.complete(third, ready: true)
precondition(readiness.state == "unavailable")
print("PASS: delayed SCK readiness, polling cancellation, late completion and successor fencing")
var concurrent = PermissionReadiness()
let owner = concurrent.observe(requestId: "owner", granted: true, now: 0)!
precondition(concurrent.observe(requestId: "other", granted: true, now: 1000) == nil, "A competing request must not replace the pending probe")
precondition(concurrent.generation == owner)
precondition(concurrent.observe(requestId: "owner", granted: true, now: 2000) == nil)
concurrent.complete(owner, ready: true)
let other = concurrent.observe(requestId: "other", granted: true, now: 2001)!
precondition(concurrent.observe(requestId: "owner", granted: true, now: 2002) == nil, "A completed owner must not cancel its successor probe")
precondition(concurrent.generation == other)
concurrent.complete(other, ready: false)
precondition(concurrent.observe(requestId: "other", granted: true, now: 2500) == nil, "Failed observation must not silently retry")
print("PASS: concurrent permission observations retain each request outcome without probe churn")

precondition(concurrent.status(for: "owner") == "ready")
precondition(concurrent.status(for: "other") == "unavailable")
var cancellation = PermissionReadiness()
let abandoned = cancellation.observe(requestId: "abandoned", granted: true, now: 0)!
precondition(cancellation.observe(requestId: "queued", granted: true, now: 2000) == nil)
precondition(cancellation.expire(now: 3000), "Foreign polling must not keep the owner alive")
precondition(cancellation.observe(requestId: "queued", granted: true, now: 4000) == nil, "A canceled OS callback must stay managed until it returns")
precondition(cancellation.status(for: "queued") == "pending")
cancellation.complete(abandoned, ready: true)
precondition(cancellation.status(for: "abandoned") == "unavailable")
let queued = cancellation.observe(requestId: "queued", granted: true, now: 4001)!
cancellation.complete(abandoned, ready: true)
precondition(cancellation.status(for: "queued") == "pending")
cancellation.complete(queued, ready: true)
precondition(cancellation.status(for: "queued") == "ready")
print("PASS: cancellation retains one managed OS callback and never revives abandoned authority")

// Figma readiness owns only its false -> true transition, never an AT-owned true.
var focused: Int? = 1
var flags: [Int: Bool] = [1:false, 2:false]
var writes: [(Int,Bool)] = []
var allowWrite = true
let figma = FigmaAccessibilityReadiness<Int>(
    current: { focused }, alive: { flags[$0] != nil },
    read: { flags[$0] }, settable: { _ in true },
    write: { owner, value in
        writes.append((owner,value))
        if allowWrite { flags[owner] = value }
        return allowWrite
    })
figma.observe(1, now: 0)
precondition(flags[1] == true && writes.count == 1)
for time in stride(from: UInt64(750), through: 6000, by: 750) {
    figma.observe(1, now: time); figma.validate(now: time)
}
precondition(writes.count == 1, "Delayed Chromium readiness must survive short repeated samples")
focused = 2; figma.validate(now: 6001)
precondition(flags[1] == false, "Window/app retarget restores only the previous owner")
figma.observe(2, now: 6002); precondition(flags[2] == true)
figma.validate(now: 9002); precondition(flags[2] == false, "Stopped observations expire")
flags[2] = true
let count = writes.count
figma.observe(2, now: 10000); figma.retire()
precondition(flags[2] == true && writes.count == count, "Preexisting assistive technology is not disabled")
flags[2] = false
figma.observe(2, now: 11000); focused = nil; figma.validate(now: 11001)
precondition(flags[2] == false, "App switch retires readiness")
focused = 1; figma.observe(1, now: 12000); figma.retire()
precondition(flags[1] == false, "Helper EOF/retirement restores ownership")
let unknown = FigmaAccessibilityReadiness<Int>(current: { 1 }, alive: { _ in true }, read: { _ in nil }, settable: { _ in true }, write: { _,_ in preconditionFailure("Unknown original must never be written") })
unknown.observe(1, now: 0); unknown.retire()
let readonly = FigmaAccessibilityReadiness<Int>(current: { 1 }, alive: { _ in true }, read: { _ in false }, settable: { _ in false }, write: { _,_ in preconditionFailure("Unsettable attribute must never be written") })
readonly.observe(1, now: 0); readonly.retire()
figma.observe(1, now: 13000); allowWrite = false; focused = 2
figma.validate(now: 13001); let failedRestoreCount = writes.count
figma.observe(2, now: 13002)
precondition(flags[2] == false && writes.count == failedRestoreCount + 1, "Failed restoration blocks successor acquisition")
allowWrite = true; figma.retire(); precondition(flags[1] == false)
print("PASS: Figma delayed readiness, scope retirement, expiry, original AT state, unavailable attributes and failed restoration fencing")

var readable = true
var restoreFlag = false
var restoreWrites: [Bool] = []
var restoreFocus: Int? = 1
let unreadable = FigmaAccessibilityReadiness<Int>(current: { restoreFocus }, alive: { _ in true },
    read: { _ in readable ? restoreFlag : nil }, settable: { _ in true },
    write: { _, value in restoreWrites.append(value); restoreFlag = value; return true })
unreadable.observe(1, now: 0)
readable = false; restoreFocus = nil
unreadable.validate(now: 1000); unreadable.retire()
precondition(restoreWrites == [true], "An unreadable setting must never be overwritten")
restoreFocus = 2; unreadable.observe(2, now: 1001)
precondition(restoreWrites == [true], "Unreadable restoration must fence the successor")
readable = true; unreadable.retire()
precondition(restoreWrites == [true, false] && !restoreFlag, "Restoration retries once the setting is readable")
print("PASS: unreadable restoration never writes, retains ownership and fences successors")

// A validator or observer can capture time first but acquire the lock last.
focused = 1
figma.observe(1, now: 20000)
figma.observe(1, now: 20100)
let orderedWrites = writes.count
figma.validate(now: 19000)
figma.observe(1, now: 18900)
precondition(flags[1] == true && writes.count == orderedWrites, "Older calls must not underflow or retire the current lease")
figma.validate(now: 23099)
precondition(flags[1] == true && writes.count == orderedWrites, "An older observation must not move the expiry backwards")
figma.validate(now: 23100)
precondition(flags[1] == false && writes.count == orderedWrites + 1, "Expiry remains relative to the latest observation")
print("PASS: out-of-order validator and observer timestamps preserve monotonic expiry without unsigned underflow")

// Session-scoped ManualAccessibilityLeases for uiTree on Electron/Chromium apps.
var manualFlags: [Int: Bool] = [10: false, 11: true, 12: false]
var manualSettable: Set<Int> = [10, 11]
var manualAlive: Set<Int> = [10, 11, 12]
var manualWrites: [(Int, Bool)] = []
var manualWriteSucceeds = true
let manualLeases = ManualAccessibilityLeases<Int>(
    alive: { manualAlive.contains($0) },
    read: { manualFlags[$0] },
    settable: { manualSettable.contains($0) },
    write: { pid, enabled in
        manualWrites.append((pid, enabled))
        if manualWriteSucceeds { manualFlags[pid] = enabled }
        return manualWriteSucceeds
    })
precondition(manualLeases.enable(10) == true && manualFlags[10] == true, "Flips false -> true and signals justEnabled")
precondition(manualLeases.enable(10) == false && manualWrites.count == 1, "Repeat enable in same session is a no-op")
precondition(manualLeases.enable(11) == false && manualFlags[11] == true && manualWrites.count == 1, "Preexisting true is never rewritten")
precondition(manualLeases.enable(12) == false && manualFlags[12] == false && manualWrites.count == 1, "Unsettable app is never written")
precondition(manualLeases.enable(99) == false && manualWrites.count == 1, "Unknown attribute app is never written")
manualLeases.retireAll()
precondition(manualFlags[10] == false && manualFlags[11] == true, "retireAll restores owned flips and preserves preexisting true")
manualWriteSucceeds = false
precondition(manualLeases.enable(10) == false && manualFlags[10] == false, "Failed write does not claim enable")
manualWriteSucceeds = true
precondition(manualLeases.enable(10) == true && manualFlags[10] == true, "Retry succeeds after transient write failure")
manualAlive.remove(10)
let writesBeforeDeadRetire = manualWrites.count
manualLeases.retireAll()
precondition(manualWrites.count == writesBeforeDeadRetire, "Terminated process lease is dropped without writing")
var manualReadable = true
var manualUnreadableFlag = false
var manualUnreadableWrites: [Bool] = []
let unreadableManual = ManualAccessibilityLeases<Int>(
    alive: { _ in true },
    read: { _ in manualReadable ? manualUnreadableFlag : nil },
    settable: { _ in true },
    write: { _, v in manualUnreadableWrites.append(v); manualUnreadableFlag = v; return true })
precondition(unreadableManual.enable(1) == true && manualUnreadableFlag == true)
manualReadable = false
unreadableManual.retireAll()
precondition(manualUnreadableWrites == [true], "Unreadable setting is never overwritten during retireAll")
manualReadable = true
unreadableManual.retireAll()
precondition(manualUnreadableWrites == [true, false] && manualUnreadableFlag == false, "Retained lease restores once readable again")
// Interaction with FigmaAccessibilityReadiness: if Figma turns off a preexisting true, manualLeases revalidates and takes ownership.
var sharedFocus: Int? = 50
var sharedFlags: [Int: Bool] = [50: false]
let sharedFigma = FigmaAccessibilityReadiness<Int>(
    current: { sharedFocus }, alive: { sharedFlags[$0] != nil },
    read: { sharedFlags[$0] }, settable: { _ in true },
    write: { pid, v in sharedFlags[pid] = v; return true })
let sharedManual = ManualAccessibilityLeases<Int>(
    alive: { sharedFlags[$0] != nil },
    read: { sharedFlags[$0] },
    settable: { _ in true },
    write: { pid, v in sharedFlags[pid] = v; return true })
sharedFigma.observe(50, now: 0)
precondition(sharedFlags[50] == true)
precondition(sharedManual.enable(50) == false, "Sees Figma's active true as preexisting")
sharedFocus = nil
sharedFigma.validate(now: 3001)
precondition(sharedFlags[50] == false, "Figma expiry restores false")
precondition(sharedManual.enable(50) == true && sharedFlags[50] == true, "Revalidates cached lease and acquires ownership when attribute flipped back to false")
sharedManual.retireAll()
precondition(sharedFlags[50] == false, "Re-acquired manual lease restores cleanly on retireAll")
print("PASS: ManualAccessibilityLeases enable, revalidate after external restore, preserve preexisting AT, skip unsettable/unknown, handle failure, and restore on retireAll")

// TileGridDiffer: 32x32 tile hashing, unchanged detection, padded dirty-rect crops,
// area-threshold / stale-base / skip fallbacks, bounded history, and idle-silent streaming.
var differ = TileGridDiffer(maxHistory: 3, tileSize: 32)
let w = 256, h = 256, bpr = w * 4
var buf = [UInt8](repeating: 42, count: bpr * h)
let h1 = buf.withUnsafeBufferPointer { ptr in
    TileGridDiffer.hashTiles(bytes: ptr.baseAddress!, width: w, height: h, bytesPerRow: bpr, tileSize: 32)
}
precondition(h1.cols == 8 && h1.rows == 8 && h1.hashes.count == 64)
let full1 = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h1.cols, rows: h1.rows, hashes: h1.hashes, diffFrom: nil)
guard case .full(let id1) = full1 else { preconditionFailure("Expected initial full frame") }
// Identical frame with diffFrom -> unchanged, same frameId
let unchanged = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h1.cols, rows: h1.rows, hashes: h1.hashes, diffFrom: id1)
precondition(unchanged == .unchanged(frameId: id1, diffOf: id1), "Identical frame must return unchanged")
// Uncommitted stream candidate does not silence next stream tick
let droppedCandidate = differ.prepareStreamCandidate(displayId: "1", width: w, height: h, cols: h1.cols, rows: h1.rows, hashes: h1.hashes)
precondition(droppedCandidate != nil, "Initial stream frame produces candidate")
let retryCandidate = differ.prepareStreamCandidate(displayId: "1", width: w, height: h, cols: h1.cols, rows: h1.rows, hashes: h1.hashes)
precondition(retryCandidate != nil, "Dropped/uncommitted stream candidate must not silence subsequent ticks")
differ.commitStreamCandidate(retryCandidate!)
precondition(differ.prepareStreamCandidate(displayId: "1", width: w, height: h, cols: h1.cols, rows: h1.rows, hashes: h1.hashes) == nil, "Committed identical stream frame must stay silent")
// Mutate a single pixel in tile (4, 3) -> padded dirty rect covers tiles [3..5] x [2..4] = (96, 64, 96, 96)
buf[(3 * 32 + 4) * bpr + (4 * 32 + 4) * 4] = 200
let h2 = buf.withUnsafeBufferPointer { ptr in
    TileGridDiffer.hashTiles(bytes: ptr.baseAddress!, width: w, height: h, bytesPerRow: bpr, tileSize: 32)
}
// Background stream committing h2 must NOT cause diffFrom:"latest" to falsely return unchanged!
let streamH2 = differ.prepareStreamCandidate(displayId: "1", width: w, height: h, cols: h2.cols, rows: h2.rows, hashes: h2.hashes)!
differ.commitStreamCandidate(streamH2)
// Explicit diffFrom pointing to committed stream frameId resolves cleanly (unchanged vs streamH2).
let explicitStreamDiff = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h2.cols, rows: h2.rows, hashes: h2.hashes, diffFrom: streamH2.frameId, diffMode: "auto")
precondition(explicitStreamDiff == .unchanged(frameId: streamH2.frameId, diffOf: streamH2.frameId), "Explicit diffFrom must resolve against committed streamHistory")
// Reset capture check with fresh differ so diffFrom:"latest" proves isolation from streamHistory:
var isolated = TileGridDiffer(maxHistory: 3, tileSize: 32)
guard case .full(_) = isolated.recordAndDiff(displayId: "1", width: w, height: h, cols: h1.cols, rows: h1.rows, hashes: h1.hashes, diffFrom: nil) else {
    preconditionFailure("Expected full frame")
}
let bgCand = isolated.prepareStreamCandidate(displayId: "1", width: w, height: h, cols: h2.cols, rows: h2.rows, hashes: h2.hashes)!
isolated.commitStreamCandidate(bgCand)
let latestAfterBg = isolated.recordAndDiff(displayId: "1", width: w, height: h, cols: h2.cols, rows: h2.rows, hashes: h2.hashes, diffFrom: "latest", diffMode: "auto")
guard case .cropped(_, _, let latestRect, _) = latestAfterBg else {
    preconditionFailure("Background stream must not mask diffFrom:latest changes, got \(latestAfterBg)")
}
precondition(latestRect == TileRect(x: 96, y: 64, width: 96, height: 96))

let cropped = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h2.cols, rows: h2.rows, hashes: h2.hashes, diffFrom: id1, diffMode: "auto")
guard case .cropped(let id2, let diffOf2, let rect2, let ratio2) = cropped else {
    preconditionFailure("Expected cropped diff outcome, got \(cropped)")
}
precondition(id2 != id1 && diffOf2 == id1 && rect2 == TileRect(x: 96, y: 64, width: 96, height: 96) && ratio2 > 0 && ratio2 < 0.25)
// diffMode == "skip" on changed frame falls back to full with reason "full"
let skipped = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h2.cols, rows: h2.rows, hashes: h2.hashes, diffFrom: id1, diffMode: "skip")
guard case .fallback(_, let skipBase, let skipReason, let skipRect, _) = skipped else {
    preconditionFailure("Expected fallback(full) for diffMode=skip")
}
precondition(skipBase == id1 && skipReason == "full" && skipRect == rect2)
// Mutate opposite corners -> padded rect covers full 256x256 -> area_threshold fallback
var bufBig = buf
bufBig[0] = 99
bufBig[(h - 2) * bpr + (w - 4) * 4] = 111
let h3 = bufBig.withUnsafeBufferPointer { ptr in
    TileGridDiffer.hashTiles(bytes: ptr.baseAddress!, width: w, height: h, bytesPerRow: bpr, tileSize: 32)
}
let bigDiff = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h3.cols, rows: h3.rows, hashes: h3.hashes, diffFrom: id1, diffMode: "auto")
guard case .fallback(let id3, let bigBase, let bigReason, _, let bigRatio) = bigDiff else {
    preconditionFailure("Expected area_threshold fallback")
}
precondition(id3 != id2 && bigBase == id1 && bigReason == "area_threshold" && (bigRatio ?? 0) >= TileGridDiffer.areaThreshold)
// Evict id1 by pushing one more unique capture (maxHistory = 3 keeps id2, id3, id4)
bufBig[4 * bpr + 4 * 4] = 77
let h4 = bufBig.withUnsafeBufferPointer { ptr in
    TileGridDiffer.hashTiles(bytes: ptr.baseAddress!, width: w, height: h, bytesPerRow: bpr, tileSize: 32)
}
let stream4 = differ.prepareStreamCandidate(displayId: "1", width: w, height: h, cols: h4.cols, rows: h4.rows, hashes: h4.hashes)
precondition(stream4 != nil && stream4!.changedRect != nil && stream4!.changedRatio > 0)
differ.commitStreamCandidate(stream4!)
// Stream commit must NOT have evicted id1 from captureHistory!
let stillPresent = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h4.cols, rows: h4.rows, hashes: h4.hashes, diffFrom: id1)
guard case .fallback(_, let stillBase, let stillReason, _, _) = stillPresent else {
    preconditionFailure("Stream commits must not evict captureHistory bases")
}
precondition(stillBase == id1 && stillReason == "area_threshold")
// Now capture one more unique frame to evict id1 from captureHistory (maxHistory = 3).
bufBig[8 * bpr + 8 * 4] = 33
let h5 = bufBig.withUnsafeBufferPointer { ptr in
    TileGridDiffer.hashTiles(bytes: ptr.baseAddress!, width: w, height: h, bytesPerRow: bpr, tileSize: 32)
}
let stale = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h5.cols, rows: h5.rows, hashes: h5.hashes, diffFrom: id1)
guard case .fallback(_, _, let staleReason, nil, nil) = stale else {
    preconditionFailure("Expected stale_base fallback after captureHistory eviction")
}
precondition(staleReason == "stale_base")
// clear() resets both histories so previous frameIds become stale_base
differ.clear()
let afterClear = differ.recordAndDiff(displayId: "1", width: w, height: h, cols: h4.cols, rows: h4.rows, hashes: h4.hashes, diffFrom: id3)
guard case .fallback(_, _, let clearReason, nil, nil) = afterClear else {
    preconditionFailure("Expected stale_base after clear()")
}
precondition(clearReason == "stale_base")
print("PASS: TileGridDiffer separated capture/stream histories, commit-on-write, unchanged, padded dirty-rect crops, skip/area_threshold/stale_base fallbacks, ring eviction, clear, and idle-silent stream")
