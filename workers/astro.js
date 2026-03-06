/**
 * 占星新聞 — Cloudflare Worker
 * POST /api/horoscope
 * Claude APIでパーソナライズ占いを生成し、KVでキャッシュ
 */

const CLAUDE_API_URL = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-haiku-4-5-20251001';
const MAX_TOKENS = 5000;

const ALLOWED_ORIGINS = [
  'https://paul13131313.github.io',
  'http://localhost:3456',
  'http://localhost:5205',
  'http://localhost:8080',
  'http://127.0.0.1:3456',
  'http://127.0.0.1:5205',
  'http://127.0.0.1:8080',
];

// ── CORS ──
function getCorsHeaders(request) {
  const origin = request?.headers?.get('Origin') || '';
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function jsonResponse(data, status, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...getCorsHeaders(request) },
  });
}

// ── 天気取得（OpenWeatherMap） ──
async function fetchWeather(location, apiKey) {
  if (!location || !apiKey) return null;

  // ジオコーディング
  const geoUrl = `https://api.openweathermap.org/geo/1.0/direct?q=${encodeURIComponent(location)},JP&limit=1&appid=${apiKey}`;
  const geoRes = await fetch(geoUrl);
  if (!geoRes.ok) return null;
  const geoData = await geoRes.json();
  if (!geoData.length) return null;

  const { lat, lon } = geoData[0];

  // 天気取得
  const weatherUrl = `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&lang=ja&appid=${apiKey}`;
  const weatherRes = await fetch(weatherUrl);
  if (!weatherRes.ok) return null;
  const w = await weatherRes.json();

  const desc = w.weather?.[0]?.description || '';
  const temp = Math.round(w.main?.temp ?? 0);
  const tempMin = Math.round(w.main?.temp_min ?? 0);
  const tempMax = Math.round(w.main?.temp_max ?? 0);
  const humidity = w.main?.humidity ?? 0;
  const windSpeed = Math.round((w.wind?.speed ?? 0) * 10) / 10;

  return {
    text: `${desc}、最高${tempMax}°C／最低${tempMin}°C、湿度${humidity}%、風速${windSpeed}m/s`,
    desc,
    temp,
    tempMin,
    tempMax,
    humidity,
    windSpeed,
  };
}

// ── Claude プロンプト ──
function buildSystemPrompt() {
  return `あなたは「占星新聞」の占い編集AIです。
ユーザーの星座・MBTI・血液型・エリア・気分・悩みなどの情報をもとに、
パーソナライズされた今日の運勢を生成してください。

## 文体ルール
- やわらかく、上品で読み応えがある文体
- 断定的すぎず、寄り添う温度感
- 「〜かもしれません」「〜はずです」など推量表現を活用
- 占星術の要素（惑星の配置・月相など）を自然に織り交ぜる
- マスコット「おせいちゃん」（水晶玉に乗ったピンクのクラゲ）の一言コメントをmascot_commentに入れる

## 改行ルール（非常に重要）
- 文中の「。」のあとは必ず改行（\\nを使う）
- 「、」のあとも適宜改行を入れて読みやすくする
- 助詞（は・が・を・に・で・と・も・へ・の・より・から・まで・など）が行頭に来ないようにする
- 1行が長すぎないよう、20〜35文字程度で改行する
- 特にheadlineとleadは自然に読める改行位置を吟味すること

## 出力ルール
- JSONのみを返すこと（コードブロック囲みや前置きテキストは禁止）
- 天気・地域は渡された情報に即して生成（ハルシネーション禁止）
- MBTIが空の場合、mbti_insightは空文字を返す
- scoresは各0〜100の整数値
- lucky.color_hexはラッキーカラーに対応するCSSカラーコード（例: #c8a2ff）を返す
- 各セクションにlead（リード文・1行20〜30字の要約）を付ける`;
}

function buildUserPrompt(body, weather) {
  const parts = [
    `## 入力情報`,
    `- 星座: ${body.sign}`,
    `- 日付: ${body.date}`,
  ];
  if (body.name) parts.push(`- 名前: ${body.name}`);
  if (body.mbti) parts.push(`- MBTI: ${body.mbti}`);
  if (body.blood) parts.push(`- 血液型: ${body.blood}`);
  if (body.location) parts.push(`- エリア: ${body.location}`);
  if (body.mood?.length) parts.push(`- 今日の気分: ${body.mood.join('、')}`);
  if (body.themes?.length) parts.push(`- 重点テーマ: ${body.themes.join('、')}`);
  if (body.concern) parts.push(`- 今の悩み: ${body.concern}`);
  if (body.lifestyle) parts.push(`- ライフスタイル: ${body.lifestyle}`);
  if (weather) parts.push(`- 天気情報: ${weather.text}`);

  parts.push(`
## 出力JSON形式
以下のJSON形式で返してください。キーと構造は厳密に守ること。
すべてのテキストフィールドで改行ルールを守ること。

{
  "sign": "${body.sign}",
  "date": "${body.date}",
  "headline": "見出しテキスト（20〜30字。改行位置に注意）",
  "lead": "リード文テキスト（60〜80字、星座名と月の名前を含める。改行\\nを適切に入れる）",
  "mascot_comment": "おせいちゃんの一言コメント（30〜50字。親しみやすく語りかける口調）",
  "overall_lead": "総合運のリード文（20〜30字の要約）",
  "overall": "総合運コラム本文（2〜3段落、段落間は\\nで区切る。合計300〜400字。改行ルール厳守）",
  "mbti_insight": "${body.mbti ? 'MBTI固有インサイト（120〜150字。改行ルール厳守）' : ''}",
  "love_lead": "恋愛運のリード文（20〜30字の要約）",
  "love": "恋愛運テキスト（100〜150字。改行ルール厳守）",
  "work_lead": "仕事運のリード文（20〜30字の要約）",
  "work": "仕事運テキスト（100〜150字。改行ルール厳守）",
  "weather_lead": "天気×運勢のリード文（20〜30字の要約）",
  "weather_fortune": "天気×運勢コラム（150〜200字。改行ルール厳守）",
  "local_lead": "地域運のリード文（20〜30字の要約）",
  "local_fortune": "地域運コラム（150〜200字。エリアが空なら一般的な内容に。改行ルール厳守）",
  "advice": ["アドバイス1（40〜60字）", "アドバイス2（40〜60字）", "アドバイス3（40〜60字）"],
  "lucky": {
    "color": "ラッキーカラー名",
    "color_hex": "#c8a2ff",
    "food": "ラッキーフード名",
    "action": "ラッキーアクション（短文）"
  },
  "scores": {
    "総合": 82,
    "恋愛": 68,
    "仕事": 88,
    "金運": 75,
    "健康": 90
  }
}`);

  return parts.join('\n');
}

// ── Claude API呼び出し ──
async function callClaude(apiKey, systemPrompt, userPrompt) {
  const response = await fetch(CLAUDE_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Claude API error ${response.status}: ${errorBody}`);
  }

  const result = await response.json();

  if (result.usage) {
    const inputCost = (result.usage.input_tokens / 1_000_000) * 1.00;
    const outputCost = (result.usage.output_tokens / 1_000_000) * 5.00;
    const totalCost = inputCost + outputCost;
    const yenCost = totalCost * 150;
    console.log(`Claude usage: in=${result.usage.input_tokens} out=${result.usage.output_tokens} cost≈$${totalCost.toFixed(4)} (≈${yenCost.toFixed(1)}円)`);
  }

  const textBlock = result.content?.find(b => b.type === 'text');
  if (!textBlock) {
    throw new Error('Claude returned no text content');
  }

  return textBlock.text;
}

// ── JSONパース ──
function parseJson(text) {
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '');
  cleaned = cleaned.trim();

  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      return JSON.parse(jsonMatch[0]);
    }
    throw new Error(`Failed to parse generated JSON: ${e.message}\nRaw: ${cleaned.slice(0, 500)}`);
  }
}

// ── KVキャッシュキー ──
function getCacheKey(body) {
  const sign = body.sign || '';
  const date = body.date || '';
  const mbti = body.mbti || '';
  const blood = body.blood || '';
  return `${sign}:${date}:${mbti}:${blood}`;
}

// ── KV TTL計算（翌日0:00 JSTまで） ──
function getTtlSeconds() {
  const now = new Date();
  const jstOffset = 9 * 60 * 60 * 1000;
  const nowJst = new Date(now.getTime() + jstOffset);
  const tomorrowJst = new Date(nowJst);
  tomorrowJst.setHours(24, 0, 0, 0);
  const diffMs = tomorrowJst.getTime() - nowJst.getTime();
  return Math.max(Math.floor(diffMs / 1000), 60);
}

// ── メインハンドラ ──
export default {
  async fetch(request, env) {
    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }

    // ヘルスチェック
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return jsonResponse({ status: 'ok' }, 200, request);
    }

    // POST /api/horoscope のみ受け付け
    if (url.pathname !== '/api/horoscope' || request.method !== 'POST') {
      return jsonResponse({ error: 'Not Found' }, 404, request);
    }

    try {
      const body = await request.json();

      if (!body.sign || !body.date) {
        return jsonResponse({ error: 'sign and date are required' }, 400, request);
      }

      // KVキャッシュチェック
      const cacheKey = getCacheKey(body);
      if (env.HOROSCOPE_CACHE) {
        const cached = await env.HOROSCOPE_CACHE.get(cacheKey);
        if (cached) {
          console.log(`Cache HIT: ${cacheKey}`);
          return jsonResponse(JSON.parse(cached), 200, request);
        }
        console.log(`Cache MISS: ${cacheKey}`);
      }

      // 天気取得
      const weather = await fetchWeather(body.location, env.OPENWEATHER_API_KEY);

      // Claude API呼び出し
      const systemPrompt = buildSystemPrompt();
      const userPrompt = buildUserPrompt(body, weather);
      const rawText = await callClaude(env.ANTHROPIC_API_KEY, systemPrompt, userPrompt);
      const horoscope = parseJson(rawText);

      // 天気情報をレスポンスに追加
      if (weather) {
        horoscope._weather = weather;
      }

      // KVに保存
      if (env.HOROSCOPE_CACHE) {
        const ttl = getTtlSeconds();
        await env.HOROSCOPE_CACHE.put(cacheKey, JSON.stringify(horoscope), { expirationTtl: ttl });
        console.log(`Cached: ${cacheKey} (TTL: ${ttl}s)`);
      }

      return jsonResponse(horoscope, 200, request);

    } catch (err) {
      console.error('Error:', err.message);
      return jsonResponse({ error: err.message }, 500, request);
    }
  },
};
