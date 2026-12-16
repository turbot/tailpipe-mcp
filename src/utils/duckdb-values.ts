import {
  DuckDBTypeId,
  JSDuckDBValueConverter,
  LIST,
  listValue,
  type DuckDBConnection,
  type DuckDBMapType,
  type DuckDBMapValue,
  type DuckDBResultReader,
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

/** A MAP the converter met, held in its row until DuckDB has written it as text. */
class PendingMap {
  text: string | null = null;

  constructor(readonly type: DuckDBMapType, readonly value: DuckDBMapValue) {}
}

/**
 * Converts a DuckDB value to the plain JavaScript value `tailpipe_query` has always returned:
 * bigint, Date, number, string, array and object as DuckDB's JavaScript conversion gives them, except that
 *  - a TIME or TIMETZ is its text form ("03:04:05"), not a bigint or an object,
 *  - a MAP is left as a PendingMap, wherever it sits (a column, a list, a struct), for readRowObjects to replace
 *    with DuckDB's own text for it,
 *  - an INTERVAL is {months, days, micros} with micros as a number, so it can be written as JSON,
 *  - a date or timestamp JavaScript cannot hold (infinity, a year beyond Date's range) is null, not an error.
 */
function createValueConverter(maps: PendingMap[]): DuckDBValueConverter<JS> {
  const convert: DuckDBValueConverter<JS> = (value, type, converter) => {
    if (value === null || value === undefined) {
      return null;
    }

    if (TEXT_TYPE_IDS.has(type.typeId)) {
      return String(value);
    }

    if (type.typeId === DuckDBTypeId.MAP) {
      const pending = new PendingMap(type as DuckDBMapType, value as DuckDBMapValue);
      maps.push(pending);
      return pending as unknown as JS;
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
 * Has DuckDB write each MAP as text, as the previous driver did with DuckDB's ToString: "{k=v, 'a,b'=NULL}",
 * with DuckDB's quoting and NULL. One query per MAP type casts every MAP of that type together.
 */
async function writeMapsAsText(maps: PendingMap[], connection: DuckDBConnection): Promise<void> {
  const byType = new Map<string, PendingMap[]>();
  for (const map of maps) {
    const key = map.type.toString();
    const group = byType.get(key);
    if (group) {
      group.push(map);
    } else {
      byType.set(key, [map]);
    }
  }

  for (const group of byType.values()) {
    const reader = await connection.runAndReadAll(
      'SELECT CAST(? AS VARCHAR[])',
      [listValue(group.map(map => map.value))],
      [LIST(group[0].type)]
    );
    const texts = (reader.getRows()[0][0] as { items: (string | null)[] }).items;
    if (texts.length !== group.length) {
      throw new Error(`DuckDB wrote ${texts.length} MAP values as text, expected ${group.length}`);
    }
    group.forEach((map, index) => {
      map.text = texts[index];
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

/** Puts each PendingMap's text where the map sat, in lists and structs too. */
function replacePendingMaps(value: unknown): unknown {
  if (value instanceof PendingMap) {
    return value.text;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      value[index] = replacePendingMaps(value[index]);
    }
    return value;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      value[key] = replacePendingMaps(value[key]);
    }
  }
  return value;
}

/** Reads every row of a result as the plain JavaScript objects `tailpipe_query` has always returned. */
export async function readRowObjects(reader: DuckDBResultReader, connection: DuckDBConnection): Promise<Record<string, JS | null>[]> {
  const maps: PendingMap[] = [];
  const rows = reader.convertRowObjects(createValueConverter(maps));

  if (maps.length > 0) {
    await writeMapsAsText(maps, connection);
    for (const row of rows) {
      replacePendingMaps(row);
    }
  }

  return rows;
}
