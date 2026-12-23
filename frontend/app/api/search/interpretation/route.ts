import { interpretSearch } from "@/lib/api/catalog";

import { badAsk, readAsk, SHARED, unanswered, UNSHARED } from "../ask";

export async function GET(request: Request) {
  const ask = readAsk(request);
  if (!ask) return badAsk();

  try {
    const understanding = await interpretSearch(ask, request.signal);
    return Response.json(understanding, { headers: understanding ? SHARED : UNSHARED });
  } catch {
    return unanswered();
  }
}
