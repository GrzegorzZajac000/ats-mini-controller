import { firmwareFileResponse } from '@/functions/firmwareFile';

// Reached only under `next dev`: in production worker.ts answers this path
// itself, before the app starts.
export const dynamic = 'force-dynamic';

export async function GET(request) {
  return (await firmwareFileResponse(request)) ?? new Response('Not found', { status: 404 });
}
