import { suggestProducts } from "@/lib/api/catalog";
import { ApiError } from "@/lib/api/client";
import { EMPTY_PREVIEW, isShareable, toPreview } from "@/lib/search-preview";

import { badAsk, readAsk, SHARED, unanswered, UNSHARED } from "../ask";

const PREVIEW_SIZE = 4;

export async function GET(request: Request) {
  const ask = readAsk(request);
  if (!ask) return badAsk();

  try {
    const page = await suggestProducts({ ...ask, page_size: PREVIEW_SIZE }, request.signal);
    return Response.json(toPreview(page), { headers: isShareable(page) ? SHARED : UNSHARED });
  } catch (error) {
    // Prices that contradict each other are an answer — nothing fits — and not an outage.
    if (error instanceof ApiError && error.isInvalidRequest) {
      return Response.json(EMPTY_PREVIEW, { headers: UNSHARED });
    }
    return unanswered();
  }
}
