/** Rows belong to argument IDs, independently of menu data and argument order. */
export interface ProcedureRow {
    before: string;
    label?: string;
}

export interface ProcedureLayout {
    rows: ProcedureRow[];
    collapsed?: boolean;
}

/** Keep valid, unique anchors in signature order. A deleted argument cannot leave an empty row. */
export const procedureLayout = (
    ids: readonly string[], rows: readonly ProcedureRow[], collapsed = false
): ProcedureLayout | null => {
    const byId = new Map<string, ProcedureRow>();
    for (const row of rows) {
        if (!row || typeof row.before !== 'string' || byId.has(row.before)) continue;
        const {before, label} = row;
        byId.set(before, typeof label === 'string' && label ? {before, label} : {before});
    }
    const ordered = ids.map(id => byId.get(id)).filter((row): row is ProcedureRow => !!row);
    if (!ordered.length) return null;
    return collapsed ? {rows: ordered, collapsed} : {rows: ordered};
};

export const readProcedureLayout = (raw: unknown, ids: readonly string[]): ProcedureLayout | null => {
    if (typeof raw !== 'string' || !raw) return null;
    try {
        const layout = JSON.parse(raw);
        return Array.isArray(layout?.rows) ? procedureLayout(ids, layout.rows, layout.collapsed === true) : null;
    } catch {
        return null;
    }
};
