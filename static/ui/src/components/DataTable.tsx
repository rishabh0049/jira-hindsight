import { useMemo, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { t } from '@ui/lib/i18n/messages';
import { cx } from '@ui/lib/cx';
import { ChevronIcon } from './Icons';
import { LiveRegion } from './LiveRegion';
import styles from './DataTable.module.css';

export type SortDirection = 'ascending' | 'descending';
export interface SortState {
  columnId: string;
  direction: SortDirection;
}

export interface Column<Row> {
  id: string;
  /** Column header text (plain string keeps the sort announcement readable). */
  header: string;
  cell: (row: Row) => ReactNode;
  /** Provide to make the column sortable. `null`/`undefined` sort last. Strings use locale collation. */
  sortValue?: (row: Row) => string | number | null | undefined;
  align?: 'start' | 'end';
  /** Render the cell as a `<th scope="row">` (the row's name). One per table is ideal. */
  rowHeader?: boolean;
  /** CSS width (e.g. `'8rem'`); set through a CSS custom property. */
  width?: string;
}

export interface DataTableProps<Row> {
  /** Accessible table name (rendered as `<caption>`). */
  caption: string;
  /** Show the caption visibly instead of visually hidden. */
  captionVisible?: boolean;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Uncontrolled initial sort. */
  initialSort?: SortState;
  /** Controlled sort. */
  sort?: SortState | null;
  onSortChange?: (sort: SortState) => void;
  /** Shown instead of the body when there are no rows. */
  emptyMessage?: ReactNode;
  dense?: boolean;
  className?: string | undefined;
}

const collator = (): Intl.Collator =>
  new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareValues(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
  c: Intl.Collator,
): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return c.compare(String(a), String(b));
}

/** Pure, stable sort. Nulls always last regardless of direction. */
export function sortRows<Row>(
  rows: readonly Row[],
  column: Column<Row> | undefined,
  direction: SortDirection,
): Row[] {
  const sortValue = column?.sortValue;
  if (!sortValue) return [...rows];
  const c = collator();
  const sign = direction === 'ascending' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: sortValue(row) }))
    .sort((x, y) => {
      const xNull = x.value === null || x.value === undefined;
      const yNull = y.value === null || y.value === undefined;
      if (xNull || yNull) return compareValues(x.value, y.value, c) || x.index - y.index;
      return sign * compareValues(x.value, y.value, c) || x.index - y.index;
    })
    .map((entry) => entry.row);
}

/**
 * A real `<table>` with sortable column headers (`aria-sort` on exactly one header, buttons inside `<th>`),
 * keyboard operable and announced via a live region. Horizontal overflow scrolls inside a focusable region.
 */
export function DataTable<Row>({
  caption,
  captionVisible = false,
  columns,
  rows,
  rowKey,
  initialSort,
  sort: controlledSort,
  onSortChange,
  emptyMessage,
  dense = false,
  className,
}: DataTableProps<Row>) {
  const [innerSort, setInnerSort] = useState<SortState | null>(initialSort ?? null);
  const [announcement, setAnnouncement] = useState('');
  const sort = controlledSort === undefined ? innerSort : controlledSort;

  const sorted = useMemo(() => {
    const column = sort ? columns.find((c) => c.id === sort.columnId) : undefined;
    return sort && column ? sortRows(rows, column, sort.direction) : [...rows];
  }, [rows, columns, sort]);

  const toggleSort = (column: Column<Row>): void => {
    const direction: SortDirection =
      sort?.columnId === column.id && sort.direction === 'ascending' ? 'descending' : 'ascending';
    const next: SortState = { columnId: column.id, direction };
    setInnerSort(next);
    onSortChange?.(next);
    setAnnouncement(
      direction === 'ascending'
        ? t('table.sortedAsc', { column: column.header })
        : t('table.sortedDesc', { column: column.header }),
    );
  };

  return (
    <div className={cx(styles.root, className)}>
      {/* A scrollable region must be keyboard reachable (WCAG 2.1.1 / axe: scrollable-region-focusable). */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- named scroll region; see above */}
      <div className={styles.scroll} role="region" aria-label={caption} tabIndex={0}>
        <table className={cx(styles.table, dense && styles.dense)}>
          <caption className={captionVisible ? styles.caption : styles.captionHidden}>
            {caption}
          </caption>
          <thead>
            <tr>
              {columns.map((column) => {
                const active = sort?.columnId === column.id ? sort.direction : undefined;
                const width = column.width;
                return (
                  <th
                    key={column.id}
                    scope="col"
                    className={cx(styles.th, column.align === 'end' && styles.end)}
                    aria-sort={column.sortValue ? (active ?? 'none') : undefined}
                    {...(width === undefined
                      ? {}
                      : { style: { '--col-w': width } as CSSProperties })}
                  >
                    {column.sortValue ? (
                      <button
                        type="button"
                        className={styles.sortButton}
                        aria-label={t('table.sortBy', { column: column.header })}
                        onClick={() => {
                          toggleSort(column);
                        }}
                      >
                        <span>{column.header}</span>
                        <span
                          className={cx(styles.sortIcon, active === undefined && styles.sortIdle)}
                          aria-hidden="true"
                        >
                          <ChevronIcon
                            size={14}
                            direction={active === 'ascending' ? 'up' : 'down'}
                          />
                        </span>
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td className={styles.empty} colSpan={Math.max(1, columns.length)}>
                  {emptyMessage ?? t('table.empty')}
                </td>
              </tr>
            ) : (
              sorted.map((row) => (
                <tr key={rowKey(row)} className={styles.tr}>
                  {columns.map((column) =>
                    column.rowHeader ? (
                      <th key={column.id} scope="row" className={cx(styles.td, styles.rowHeader)}>
                        {column.cell(row)}
                      </th>
                    ) : (
                      <td
                        key={column.id}
                        className={cx(styles.td, column.align === 'end' && styles.end)}
                      >
                        {column.cell(row)}
                      </td>
                    ),
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <LiveRegion message={announcement} />
    </div>
  );
}
