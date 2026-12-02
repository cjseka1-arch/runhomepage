module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // 10분마다 네이버 블로그 새 글 자동 갱신
  res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=3600');

  const BLOG_ID = 'runmath80';
  const RSS_URL = `https://rss.blog.naver.com/${BLOG_ID}.xml`;

  const decodeEntities = (str = '') =>
    str
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

  const extractTag = (block, tagName) => {
    const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const match = block.match(regex);
    if (!match) return '';
    return match[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
  };

  const formatKstDate = (pubDateStr) => {
    const d = new Date(pubDateStr);
    if (Number.isNaN(d.getTime())) return '';
    const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
    const yyyy = kst.getUTCFullYear();
    const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(kst.getUTCDate()).padStart(2, '0');
    return `${yyyy}.${mm}.${dd}`;
  };

  try {
    const response = await fetch(RSS_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; RunMathBot/1.0)',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
    });

    if (!response.ok) {
      throw new Error(`Naver RSS 요청 실패: ${response.status}`);
    }

    const xml = await response.text();
    const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];

    const posts = itemMatches.slice(0, 6).map((itemXml) => {
      const title = decodeEntities(extractTag(itemXml, 'title'));
      const rawLink = extractTag(itemXml, 'link');
      const link = rawLink ? rawLink.split('?')[0] : `https://blog.naver.com/${BLOG_ID}`;
      const rawCategory = decodeEntities(extractTag(itemXml, 'category'));
      const category = (!rawCategory || rawCategory === '낙서장') ? '교육 칼럼' : rawCategory;
      const pubDate = extractTag(itemXml, 'pubDate');
      const date = formatKstDate(pubDate);

      const rawDesc = extractTag(itemXml, 'description');
      const imgMatch = rawDesc.match(/<img[^>]+src=["']([^"']+)["']/i);
      const thumbnail = imgMatch ? imgMatch[1] : '';

      const cleanDesc = decodeEntities(rawDesc.replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      const summary = cleanDesc.length > 130 ? `${cleanDesc.slice(0, 130)}...` : cleanDesc;

      return {
        title,
        link,
        category,
        pubDate,
        date,
        description: summary,
        summary,
        thumbnail,
      };
    });

    return res.status(200).json({
      ok: true,
      success: true,
      blogUrl: `https://blog.naver.com/${BLOG_ID}`,
      updatedAt: new Date().toISOString(),
      posts,
      items: posts,
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      success: false,
      error: error.message || '블로그 RSS 불러오기 실패',
      posts: [],
      items: [],
    });
  }
};
