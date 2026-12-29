import { SITE_URL } from '@/const/site';

// JSON 404 for unknown /api/* paths. Without this, probes (including AI
// agents) get Next's HTML 404 page, which they can't parse for recovery.
// Static segments (/api/eibi, /api/solar, …) take precedence over this
// catch-all.
//
// KEEP `endpoints` IN STEP WITH src/app/api/. It listed three routes while six
// existed, which is worse than listing none: an agent that trusts it concludes
// /api/heard does not exist. /api/heard also accepts POST, so "read-only" is no
// longer true of this site as a whole — public/llms.txt, public/llms-full.txt
// and public/openapi.json all say so now.
const notFound = () =>
  Response.json(
    {
      error: 'Not found',
      endpoints: [
        '/api/eibi',
        '/api/solar',
        '/api/dxc',
        '/api/pota',
        '/api/heard',
        '/api/firmware-releases',
        '/api/aliexpress?action=gear',
      ],
      documentation: `${SITE_URL}/openapi.json`,
    },
    { status: 404 }
  );

export const GET = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
