import { SITE_URL } from '@/const/site';

// AI crawlers are listed explicitly (same policy as '*') to signal an
// intentional allow — answer-engine visibility depends on these bots being
// able to read the page. /api/ is disallowed as a crawl surface, but the two
// documented public endpoints stay allowed (longest-match rule wins) so
// robots-respecting agents can use what openapi.json/llms.txt advertise.
const POLICY = {
  allow: ['/', '/api/eibi', '/api/solar'],
  disallow: '/api/',
};

export default function robots() {
  return {
    rules: [
      { userAgent: '*', ...POLICY },
      {
        userAgent: [
          'GPTBot',
          'OAI-SearchBot',
          'ChatGPT-User',
          'ClaudeBot',
          'Claude-User',
          'PerplexityBot',
          'Google-Extended',
          'Meta-ExternalAgent',
        ],
        ...POLICY,
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
