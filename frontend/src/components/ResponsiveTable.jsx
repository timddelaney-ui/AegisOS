import React from "react";

/**
 * One markup for every screen size: a real <table> on desktop that CSS (.rt in App.css) turns into
 * stacked, labelled cards below the desktop breakpoint. Explicit roles keep table semantics for
 * assistive tech while the layout is display:block.
 *
 * columns: [{ key, header, render(row), className?, hideHeader? }]
 */
export default function ResponsiveTable({ caption, columns, rows, rowKey, rowProps, empty, className = "" }) {
  return (
    <table className={`rt ${className}`} role="table">
      <caption className="rt-caption">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((column) => (
            <th key={column.key} role="columnheader" scope="col" className={column.className}>
              {column.hideHeader ? <span className="sr-only">{column.header}</span> : column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.length === 0 && empty && (
          <tr role="row"><td role="cell" colSpan={columns.length} className="rt-empty">{empty}</td></tr>
        )}
        {rows.map((row) => (
          <tr key={rowKey(row)} role="row" {...(rowProps ? rowProps(row) : {})}>
            {columns.map((column) => (
              <td key={column.key} role="cell" data-label={column.hideHeader ? undefined : column.header} className={column.className}>
                {column.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
