import {
  DuckDBTypeId,
  JSDuckDBValueConverter,
  LIST,
  listValue,
  type DuckDBConnection,
  type DuckDBResultReader,
  type DuckDBType,
  type DuckDBValue,
  type DuckDBValueConverter,
  type JS
} from '@duckdb/node-api';

const DATE_TYPE_IDS: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.DATE,
  DuckDBTypeId.TIMESTAMP,
  DuckDBTypeId.TIMESTAMP_S,
  DuckDBTypeId.TIMESTAMP_MS,
  DuckDBTypeId.TIMESTAMP_NS,
  DuckDBTypeId.TIMESTAMP_TZ
]);

// A value of these types is its text form (a bit string "101", a time "03:04:05"), as the previous driver returned it.
const TEXT_TYPE_IDS: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.BIT,
  DuckDBTypeId.TIME,
  DuckDBTypeId.TIME_NS,
  DuckDBTypeId.TIME_TZ
]);

// A value of these types is DuckDB's own text for it ("{k=v}", "[1, 2]", "2"), however deeply it sits.
const DUCKDB_TEXT_TYPE_IDS: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.MAP,
  DuckDBTypeId.UNION,
  DuckDBTypeId.ARRAY
]);

/** A MAP, UNION or fixed-size ARRAY the converter met, held in its row until DuckDB has written it as text. */
class PendingText {
  text: string | null = null;

  constructor(readonly type: DuckDBType, readonly value: DuckDBValue) {}
}

/**
 * Converts a DuckDB value to the plain JavaScript value `tailpipe_query` has always returned:
 * bigint, Date, number, string, array and object as DuckDB's JavaScript conversion gives them, except that
 *  - a BIT, TIME or TIMETZ is its text form ("101", "03:04:05"), not bytes, a bigint or an object,
 *  - a MAP, UNION or fixed-size ARRAY is left as a PendingText, wherever it sits (a column, a list, a struct), for
 *    readRowObjects to replace with DuckDB's own text for it,
 *  - an INTERVAL is {months, days, micros} with micros as a number, so it can be written as JSON,
 *  - a date or timestamp JavaScript cannot hold (infinity, a year beyond Date's range) is null, not an error.
 */
function createValueConverter(pending: PendingText[]): DuckDBValueConverter<JS> {
  const convert: DuckDBValueConverter<JS> = (value, type, converter) => {
    if (value === null || value === undefined) {
      return null;
    }

    if (TEXT_TYPE_IDS.has(type.typeId)) {
      return String(value);
    }

    if (DUCKDB_TEXT_TYPE_IDS.has(type.typeId)) {
      const text = new PendingText(type, value as DuckDBValue);
      pending.push(text);
      return text as unknown as JS;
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
  return convert;
}

/**
 * Has DuckDB write each pending value as text, as the previous driver did with DuckDB's ToString:
 * "{k=v, 'a,b'=NULL}" for a MAP, "[1, 2]" for a fixed-size ARRAY, "2" for a UNION holding 2, with DuckDB's quoting
 * and NULL. One query per type casts every value of that type together.
 *
 * The cast runs on `textConnection`, a connection whose TimeZone is UTC: DuckDB writes a TIMESTAMPTZ in the session's
 * zone, and the previous driver wrote UTC whatever the machine's zone. A connection of its own means the cast never
 * changes the zone of the connection the user's queries run on, however queries overlap.
 */
function writePendingAsText(pending: PendingText[], textConnection: DuckDBConnection): Promise<void> {
  // The cast is a prepared statement, and the driver fails two of them overlapping on one connection: one at a time
  const previous = textCastQueues.get(textConnection) ?? Promise.resolve();
  const done = previous.then(() => castPendingAsText(pending, textConnection));
  textCastQueues.set(textConnection, done.catch(() => undefined));
  return done;
}

const textCastQueues = new WeakMap<DuckDBConnection, Promise<unknown>>();

async function castPendingAsText(pending: PendingText[], textConnection: DuckDBConnection): Promise<void> {
  const byType = new Map<string, PendingText[]>();
  for (const item of pending) {
    const key = item.type.toString();
    const group = byType.get(key);
    if (group) {
      group.push(item);
    } else {
      byType.set(key, [item]);
    }
  }

  for (const group of byType.values()) {
    const reader = await textConnection.runAndReadAll(
      'SELECT CAST(? AS VARCHAR[])',
      [listValue(group.map(item => item.value))],
      [LIST(group[0].type)]
    );
    const texts = (reader.getRows()[0][0] as { items: (string | null)[] }).items;
    if (texts.length !== group.length) {
      throw new Error(`DuckDB wrote ${texts.length} values of type ${group[0].type.toString()} as text, expected ${group.length}`);
    }
    group.forEach((item, index) => {
      item.text = texts[index];
    });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Puts each PendingText's text where the value sat, in lists and structs too. */
function replacePendingText(value: unknown): unknown {
  if (value instanceof PendingText) {
    return value.text;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      value[index] = replacePendingText(value[index]);
    }
    return value;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      value[key] = replacePendingText(value[key]);
    }
  }
  return value;
}

/** Reads every row of a result as the plain JavaScript objects `tailpipe_query` has always returned. */
export async function readRowObjects(reader: DuckDBResultReader, textConnection: DuckDBConnection): Promise<Record<string, JS | null>[]> {
  const pending: PendingText[] = [];
  const rows = reader.convertRowObjects(createValueConverter(pending));

  if (pending.length > 0) {
    await writePendingAsText(pending, textConnection);
    for (const row of rows) {
      replacePendingText(row);
    }
  }

  return rows;
}
