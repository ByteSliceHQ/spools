import { useState } from 'react'

import { type RecordData, toMoment } from './fields'

/**
 * A value someone just chose, shown in place of the record's own from the
 * moment it is chosen until the page holds the record as it was saved.
 *
 * The page reads again after a save (`router.invalidate()`), but that promise
 * settles before the record's own route has handed its new data over: a value
 * dropped then would show the old one for as long as that read takes. So the
 * chosen value is held against the record as it was (`updatedAt`). Once the
 * record on the page is a later one, the record speaks for itself again,
 * whenever that is; a save that fails drops it at once.
 */
export function usePending<Chosen>(record: RecordData) {
  const [pending, setPending] = useState<{ readonly chosen: Chosen; readonly before: string }>()
  const version = toMoment(record['updatedAt'])?.toISOString() ?? ''

  return {
    /** What to show instead of the record's own value, while the record is still the one it was chosen on. */
    chosen: pending?.before === version ? pending.chosen : undefined,
    /** Shows `chosen` until the record has been read again. */
    choose: (chosen: Chosen) => setPending({ chosen, before: version }),
    /** Back to what the record says: the save failed. */
    drop: () => setPending(undefined),
  }
}
