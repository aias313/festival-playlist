export default async function handler(req, res) {
  // Only allow POST
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { dataUrl, mimeType } = req.body;

  if (!dataUrl) {
    return res.status(400).json({ error: 'Missing dataUrl' });
  }

  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        max_tokens: 1024,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: dataUrl, detail: 'high' },
              },
              {
                type: 'text',
                text: 'List only the performing artist and band names from this festival poster. Return them as a plain JSON array of strings with no other text, markdown, or explanation. Example: ["Artist One","Band Two","DJ Three"]. Exclude the festival name, sponsors, stage names, dates, venues, and any non-performer text.',
              },
            ],
          },
        ],
      }),
    });

    const data = await response.json();
    return res.status(response.status).json(data);
  } catch (err) {
    return res.status(500).json({ error: 'Proxy error: ' + err.message });
  }
}

