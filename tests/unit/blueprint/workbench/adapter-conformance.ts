// Policy-independent contract checks shared by the workbench adapters.
export function sharedAdapterConformance(make: (document?: any) => any, initialDocument: () => any): void {
  const commands = ['setPending','discardPending','editContext','applySection','removeEvidence','removeIntention','addBankQuestion','recordAcceptance','createBaseline'];
  const excluded = ['edit','execute','fenceRecovery','inspectSession','adoptReviewed','adoptReleaseReview','startLargeReview','visitLargeReviewPage','adoptLargeReview','cancelLargeReview','retryCleanup','discardStaleSaveReceipt','discardStaleImportResult','create','applyImport','prepareSave','discardSession'];
  it('clones and freezes snapshots and isolates the supplied document', () => {
    const document = initialDocument(); const adapter = make(document);
    const first = adapter.snapshot(); document.context.title = 'Changed outside';
    expect(first.document.context.title).toBe('Original');
    expect(Object.isFrozen(first)).toBe(true); expect(Object.isFrozen(first.document.context)).toBe(true);
    expect(Object.isFrozen(first.pending)).toBe(true); expect(adapter.snapshot()).not.toBe(first);
    expect(adapter.snapshot().document).not.toBe(first.document);
  });
  it('exposes render state without session or credential handles', () => {
    const adapter = make();
    const snapshot = adapter.snapshot();
    for (const key of ['document','readiness','technicalChecks','contractValidation','pending','pendingVersion','revision','dirty','busy','blocked','editUncertain','editConflict','message']) expect(snapshot).toHaveProperty(key);
    for (const key of ['token','session','sessionId','fetcher','releaseReview','releaseGuard','largeReview','recovery']) expect(snapshot).not.toHaveProperty(key);
    expect(typeof snapshot.pendingVersion).toBe('number');
    expect(typeof snapshot.dirty).toBe('boolean');
    const version = snapshot.pendingVersion;
    adapter.setPending('title','draft');
    expect(adapter.snapshot().pendingVersion).toBeGreaterThan(version);
  });
  it('subscribes, unsubscribes, and round trips pending input', () => {
    const adapter = make(); const listener = jest.fn(); const unsubscribe = adapter.subscribe(listener);
    expect(adapter.setPending('title','draft')).toBe(true); expect(adapter.snapshot().pending.title).toBe('draft');
    expect(listener).toHaveBeenCalled(); expect(adapter.discardPending()).toBe(true); expect(adapter.snapshot().pending).toEqual({});
    unsubscribe(); const calls = listener.mock.calls.length; adapter.setPending('title','other'); expect(listener).toHaveBeenCalledTimes(calls);
  });
  it('keeps separate instances independent', async () => {
    const first = make(); const second = make(); first.setPending('title','first');
    expect(await first.editContext()).toEqual({ok:true});
    expect(second.snapshot().document.context.title).toBe('Original'); expect(second.snapshot().pending).toEqual({});
  });
  it('exposes only the shared command surface and stops notifications after disposal', () => {
    const adapter = make(); for (const name of commands) expect(adapter[name]).toEqual(expect.any(Function));
    for (const name of excluded) expect(adapter).not.toHaveProperty(name);
    const listener = jest.fn(); adapter.subscribe(listener); adapter.dispose(); adapter.dispose();
    adapter.setPending('title','after'); expect(listener).not.toHaveBeenCalled();
    adapter.subscribe(listener); adapter.discardPending(); expect(listener).not.toHaveBeenCalled();
  });
}
