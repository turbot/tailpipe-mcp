import {
  DuckDBTypeId,
  JSDuckDBValueConverter,
  type DuckDBValueConverter,
  type JS
} from '@duckdb/node-api';

const DATE_TYPE_IDS: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.DATE,
  DuckDBTypeId.TIMESTAMP,
  DuckDBTypeId.TIMESTAMP_S,
  DuckDBTypeId.TIMESTAMP_MS,
  DuckDBTypeId.TIMESTAMP_NS,
  DuckDBTypeId.TIMESTAMP_TZ,
  DuckDBTypeId.TIMESTAMP_TZ_NS
]);

const TEXT_TYPE_IDS: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.TIME,
  DuckDBTypeId.TIME_NS,
  DuckDBTypeId.TIME_TZ
]);

/**
 * Converts a DuckDB value to the plain JavaScript value `tailpipe_query` has always returned:
 * bigint, Date, number, string, array and object as DuckDB's JavaScript conversion gives them, except that
 *  - a TIME or TIMETZ is its text form ("03:04:05"), not a bigint or an object,
 *  - a MAP nested in a list or struct is "{key=value, key2=value2}", not a list of entries (a top-level MAP column is
 *    written by DuckDB itself, in DatabaseService.runQuery),
 *  - an INTERVAL is {months, days, micros} with micros as a number, so it can be written as JSON,
 *  - a date or timestamp JavaScript cannot hold (infinity, a year beyond Date's range) is null, not an error.
 */
export const tailpipeValueConverter: DuckDBValueConverter<JS> = (value, type, converter) => {
  if (value === null || value === undefined) {
    return null;
  }

  if (TEXT_TYPE_IDS.has(type.typeId)) {
    return String(value);
  }

  if (type.typeId === DuckDBTypeId.MAP) {
    const entries = (value as { entries: { key: unknown; value: unknown }[] }).entries;
    return `{${entries.map(entry => `${String(entry.key)}=${String(entry.value)}`).join(', ')}}`;
  }

  if (type.typeId === DuckDBTypeId.INTERVAL) {
    const { months, days, micros } = JSDuckDBValueConverter(value, type, converter) as { months: number; days: number; micros: bigint };
    return { months, days, micros: Number(micros) };
  }

  if (DATE_TYPE_IDS.has(type.typeId)) {
    try {
      return JSDuckDBValueConverter(value, type, converter);
    } catch {
      return null;
    }
  }

  return JSDuckDBValueConverter(value, type, converter);
};
