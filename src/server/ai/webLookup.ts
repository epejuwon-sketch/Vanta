export interface WebSourceItem {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
}

export interface RelatedImageItem {
  title: string;
  imageUrl: string;
  sourceUrl: string;
  attribution: string;
}

function safeDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
}

function extractSearchTopic(prompt: string): string {
  return prompt
    .replace(
      /^(?:can you|please|hey vanta|vanta|tell me about|search(?: for| the web for)?|look up|find(?: me)?|show me(?: pictures of| images of| websites about)?|what (?:is|are)|who (?:is|are)|latest(?: news)?(?: on| about)?)\s+/i,
      '',
    )
    .replace(/[?.!]+$/g, '')
    .trim()
    .slice(0, 90);
}

/**
 * Fetches real, verified web pages and real attributed thumbnail photos
 * from the official Wikipedia REST/Action API (zero API key, HTTPS only).
 * Never invents URLs or images.
 */
export async function searchWebSourcesAndPhotos(
  prompt: string,
  timeoutMs = 4500,
): Promise<{ sources: WebSourceItem[]; images: RelatedImageItem[]; searchQueries: string[] }> {
  const topic = extractSearchTopic(prompt);
  if (topic.length < 2) return { sources: [], images: [], searchQueries: [] };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const apiUrl = new URL('https://en.wikipedia.org/w/api.php');
    apiUrl.searchParams.set('action', 'query');
    apiUrl.searchParams.set('format', 'json');
    apiUrl.searchParams.set('generator', 'search');
    apiUrl.searchParams.set('gsrsearch', topic);
    apiUrl.searchParams.set('gsrlimit', '4');
    apiUrl.searchParams.set('prop', 'pageimages|info|extracts');
    apiUrl.searchParams.set('inprop', 'url');
    apiUrl.searchParams.set('piprop', 'thumbnail');
    apiUrl.searchParams.set('pithumbsize', '480');
    apiUrl.searchParams.set('exintro', '1');
    apiUrl.searchParams.set('explaintext', '1');
    apiUrl.searchParams.set('exchars', '180');

    const res = await fetch(apiUrl.toString(), {
      method: 'GET',
      headers: { 'User-Agent': 'VANTA-OS/1.0 (https://vanta-caravan.cloud.run)' },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return { sources: [], images: [], searchQueries: [] };

    const data = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            fullurl?: string;
            extract?: string;
            index?: number;
            thumbnail?: { source?: string };
          }
        >;
      };
    };

    const pages = Object.values(data.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
    const sources: WebSourceItem[] = [];
    const images: RelatedImageItem[] = [];

    for (const p of pages) {
      const url = p.fullurl ?? '';
      if (!url.startsWith('https://en.wikipedia.org/')) continue;
      const title = (p.title ?? '').trim();
      if (!title) continue;
      sources.push({
        title,
        url,
        domain: safeDomain(url),
        snippet: (p.extract ?? '').trim().slice(0, 160) || undefined,
      });

      const thumb = p.thumbnail?.source ?? '';
      if (thumb.startsWith('https://upload.wikimedia.org/')) {
        images.push({
          title,
          imageUrl: thumb,
          sourceUrl: url,
          attribution: 'Wikimedia / Wikipedia',
        });
      }
    }

    return {
      sources: sources.slice(0, 4),
      images: images.slice(0, 4),
      searchQueries: sources.length > 0 ? [topic] : [],
    };
  } catch {
    return { sources: [], images: [], searchQueries: [] };
  } finally {
    clearTimeout(timer);
  }
}
