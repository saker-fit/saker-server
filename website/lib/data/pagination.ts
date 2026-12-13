/** Complete, stably ordered PostgREST reads below its configured row ceiling. */
export async function readAllRows<T = any>(query: () => any, maximum = 100_000): Promise<T[]> {
  const pageSize = 500;
  const rows: T[] = [];
  for (let offset = 0; ;) {
    const builder = query();
    // Injectable complete-result transports (unit fixtures) need no range API.
    // Every production Supabase query supports range().
    const paged = typeof builder.range === 'function';
    const response = await (paged ? builder.range(offset, offset + pageSize - 1) : builder);
    if (response.error) throw response.error;
    const page = (response.data ?? []) as T[];
    rows.push(...page);
    if (rows.length > maximum) throw new Error('This result is too large. Narrow the date range and try again.');
    if (!paged || page.length === 0) return rows;
    // Hosted max_rows can be smaller than our request size. The actual number
    // received is the only safe continuation offset.
    offset += page.length;
  }
}

/** Bound URL/filter size as well as result size for dependent-row lookups. */
export async function readRowsForIds<T = any>(ids: Array<string | number>, query: (ids: Array<string | number>) => any): Promise<T[]> {
  const distinct = Array.from(new Map(ids.map(id=>[String(id),id])).values());
  const rows: T[] = [];
  for (let offset = 0; offset < distinct.length; offset += 100) {
    rows.push(...await readAllRows<T>(() => query(distinct.slice(offset, offset + 100))));
    if(rows.length>100_000)throw new Error('This result is too large. Narrow the date range and try again.');
  }
  return rows;
}

export async function readAllRowsResponse<T = any>(query: () => any) {
  try { return { data: await readAllRows<T>(query), error: null }; }
  catch (error: any) { return { data: null, error }; }
}
export async function readRowsForIdsResponse<T = any>(ids:Array<string|number>,query:(ids:Array<string|number>)=>any) {
  try { return {data:await readRowsForIds<T>(ids,query),error:null}; }
  catch(error:any) { return {data:null,error}; }
}
