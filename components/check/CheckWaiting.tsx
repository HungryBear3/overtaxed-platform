'use client'

/** No stages, percentages or completion estimates: the API sends one response. */
export function CheckWaiting({ onCancel }: { onCancel: () => void }) {
  return <section className="ot-check-waiting" aria-label="While your check runs">
    <div role="status" aria-label="Assessment check in progress" aria-live="polite" aria-atomic="true">
      <strong>Waiting for the check response</strong>
      <p>No comparison is ready yet. We show figures only when the returned records support them.</p>
      <p>While you wait, here is a checklist for your own records:</p>
      <ul>
        <li>Dated photos of the property and any damage</li>
        <li>Notes on condition issues and repair estimates</li>
        <li>A recent appraisal, if you already have one</li>
      </ul>
      <p>No upload or signup is needed. Editing your entry discards this pending result.</p>
    </div>
    <button type="button" onClick={onCancel}>Cancel check</button>
    <p>Cancelling stops waiting here; processing on the server may still finish.</p>
  </section>
}
