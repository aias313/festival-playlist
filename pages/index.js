import Head from 'next/head';
import { useEffect } from 'react';

export default function Home() {
  useEffect(() => {
    /* ══════════════════════════════════════
       CONFIG
    ══════════════════════════════════════ */
    const CLIENT_ID = 'b024e8bb797b414c99b55c4379b60314';
    // Use current origin for redirect (add this URL in your Spotify app Redirect URIs)
    const REDIRECT_URI = window.location.origin + '/';
    const SCOPES = [
      'playlist-modify-public',
      'playlist-modify-private',
      'user-read-private',
      'user-read-email',
    ].join(' ');

    /* ── PKCE helpers ── */
    async function sha256(plain) {
      const encoder = new TextEncoder();
      const data = encoder.encode(plain);
      return crypto.subtle.digest('SHA-256', data);
    }
    function base64urlEncode(buffer) {
      return btoa(String.fromCharCode(...new Uint8Array(buffer)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=/g, '');
    }
    function generateCodeVerifier() {
      const array = new Uint8Array(64);
      crypto.getRandomValues(array);
      return base64urlEncode(array);
    }
    async function generateCodeChallenge(verifier) {
      const hashed = await sha256(verifier);
      return base64urlEncode(hashed);
    }

    /* ══════════════════════════════════════
       STATE
    ══════════════════════════════════════ */
    let accessToken = null;
    let userId = null;
    let detectedArtists = [];
    let trackUris = [];

    /* ══════════════════════════════════════
       SPOTIFY AUTH (PKCE)
    ══════════════════════════════════════ */
    const loginBtn = document.getElementById('spotify-login-btn');
    if (loginBtn) {
      loginBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        const verifier = generateCodeVerifier();
        const challenge = await generateCodeChallenge(verifier);
        sessionStorage.setItem('pkce_verifier', verifier);

        const params = new URLSearchParams({
          client_id: CLIENT_ID,
          response_type: 'code',
          redirect_uri: REDIRECT_URI,
          scope: SCOPES,
          code_challenge_method: 'S256',
          code_challenge: challenge,
        });
        window.location.href =
          'https://accounts.spotify.com/authorize?' + params;
      });
    }

    async function handleCallback() {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      const error = params.get('error');

      if (error) {
        showToast('Spotify auth failed: ' + error, 'error');
        return;
      }
      if (!code) return;

      // Clean URL
      window.history.replaceState({}, document.title, window.location.pathname);

      const verifier = sessionStorage.getItem('pkce_verifier');
      if (!verifier) {
        showToast('Auth session lost. Please try again.', 'error');
        return;
      }

      try {
        const res = await fetch('https://accounts.spotify.com/api/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: REDIRECT_URI,
            client_id: CLIENT_ID,
            code_verifier: verifier,
          }),
        });
        const data = await res.json();
        console.log('[Spotify token response]', data);

        if (data.access_token) {
          accessToken = data.access_token;
          const expiresAt = Date.now() + (data.expires_in - 60) * 1000; // 60s buffer
          sessionStorage.setItem('spotify_token', accessToken);
          sessionStorage.setItem('spotify_expires_at', String(expiresAt));
          if (data.refresh_token)
            sessionStorage.setItem('spotify_refresh', data.refresh_token);
          sessionStorage.removeItem('pkce_verifier');
          await fetchUserProfile();
          showApp();
        } else {
          // Surface the real Spotify error
          const msg = data.error_description || data.error || 'Unknown error';
          const authStatus = document.getElementById('auth-status');
          if (authStatus) authStatus.textContent = '❌ ' + msg;
          showToast('Auth failed: ' + msg, 'error');
          console.error('[Spotify auth error]', data);
        }
      } catch (err) {
        const authStatus = document.getElementById('auth-status');
        if (authStatus) authStatus.textContent = '❌ Network error';
        showToast('Network error during auth: ' + err.message, 'error');
        console.error('[Auth network error]', err);
      }
    }

    async function fetchUserProfile() {
      const res = await spotifyFetch('/me');
      userId = res.id;
      const authStatus = document.getElementById('auth-status');
      if (authStatus)
        authStatus.textContent = `Connected as ${
          res.display_name || res.email
        }`;
    }

    function showApp() {
      const auth = document.getElementById('auth-section');
      const app = document.getElementById('app');
      if (auth) auth.classList.add('hidden');
      if (app) app.classList.remove('hidden');
    }

    /* ── Restore token from session ── */
    function tryRestoreSession() {
      const token = sessionStorage.getItem('spotify_token');
      if (token) {
        accessToken = token;
        fetchUserProfile()
          .then(showApp)
          .catch(() => sessionStorage.removeItem('spotify_token'));
      }
    }

    /* ══════════════════════════════════════
       SPOTIFY API WRAPPER
    ══════════════════════════════════════ */
    async function spotifyFetch(path, options = {}) {
      const res = await fetch('https://api.spotify.com/v1' + path, {
        ...options,
        headers: {
          Authorization: 'Bearer ' + accessToken,
          'Content-Type': 'application/json',
          ...(options.headers || {}),
        },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error?.message || res.statusText);
      }
      if (res.status === 204) return null;
      return res.json();
    }

    /* Search for an artist, get their top tracks */
    async function getArtistTopTracks(artistName) {
      const search = await spotifyFetch(
        `/search?q=${encodeURIComponent(artistName)}&type=artist&limit=3`,
      );
      const artists = search.artists?.items;
      if (!artists?.length) return [];

      const artist = artists[0];
      const tracks = await spotifyFetch(
        `/artists/${artist.id}/top-tracks?market=CA`,
      );
      return (tracks.tracks || []).slice(0, 3).map((t) => ({
        uri: t.uri,
        name: t.name,
        artist: t.artists.map((a) => a.name).join(', '),
        album: t.album.name,
        image: t.album.images[1]?.url || t.album.images[0]?.url,
        duration: formatDuration(t.duration_ms),
      }));
    }

    async function searchFestivalArtists(festivalName) {
      const query = festivalName.replace(/festival|music|arts/gi, '').trim();
      const res = await spotifyFetch(
        `/search?q=${encodeURIComponent(query)}&type=artist&limit=12`,
      );
      return (res.artists?.items || []).map((a) => a.name);
    }

    function formatDuration(ms) {
      const s = Math.floor(ms / 1000);
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    /* ══════════════════════════════════════
       2026 FESTIVAL LINEUPS (verified)
    ══════════════════════════════════════ */
    const FESTIVAL_ARTISTS = {
      'Ottawa Bluesfest': [
        'Limp Bizkit',
        'Gwen Stefani',
        'Ella Langley',
        'Cody Johnson',
        'The Lumineers',
        'Sheryl Crow',
        'Hardy',
        'Cypress Hill',
        'Conan Gray',
        'Natasha Bedingfield',
        'Death From Above 1979',
        'Mariah the Scientist',
        'Shaggy',
        'The Sheepdogs',
        'Steve Earle',
        'Grace Bowers',
        'The Guess Who',
        'Valerie June',
        'Jessie Murph',
        'Digable Planets',
        'Marc Rebillet',
        'Elisapie',
        'Connor Price',
      ],
      'Coachella Valley Music and Arts Festival': [
        'Justin Bieber',
        'Sabrina Carpenter',
        'Karol G',
        'Anyma',
        'The Strokes',
        'David Byrne',
        'Young Thug',
        'The xx',
        'Iggy Pop',
        'Ethel Cain',
        'Interpol',
        'Turnstile',
        'Laufey',
        'Wet Leg',
        'FKA Twigs',
        'Clipse',
        'Disclosure',
        'Little Simz',
        'PinkPantheress',
        'Foster the People',
        'Blood Orange',
        'Devo',
        'Moby',
        'Major Lazer',
        'Solomun',
        'Alex G',
        'Teddy Swims',
        'Addison Rae',
      ],
      'Bonnaroo Music and Arts Festival': [
        'The Strokes',
        'Noah Kahan',
        'Skrillex',
        'RUFUS DU SOL',
        'Turnstile',
        'Alabama Shakes',
        'Clipse',
        'Wet Leg',
        'Geese',
        'Japanese Breakfast',
        'Amyl and the Sniffers',
        'Four Tet',
        'Blood Orange',
        'Vince Staples',
        'Major Lazer',
        'Kesha',
        'GRiZ',
        'Yungblud',
        'Jessie Murph',
        'Tedeschi Trucks Band',
        'Modest Mouse',
        'The Neighbourhood',
        'Trombone Shorty',
        'Tash Sultana',
        'Freddie Gibbs',
        'Smino',
        'Wednesday',
        'Mt. Joy',
        'Passion Pit',
        'Weird Al Yankovic',
      ],
      'Osheaga Music and Arts Festival': [
        'Doechii',
        'The Killers',
        'Tyler the Creator',
        'Olivia Rodrigo',
        'Lucy Dacus',
        'TV on the Radio',
        'Future Islands',
        'Jamie xx',
        'Chet Faker',
        'Amyl and the Sniffers',
        'Japanese Breakfast',
      ],
      'Tomorrowland Belgium': [
        'Calvin Harris',
        'Martin Garrix',
        'David Guetta',
        'Fisher',
        'Hardwell',
        'John Summit',
        'Dimitri Vegas & Like Mike',
        'Sebastian Ingrosso',
        'Lost Frequencies',
        'The Chainsmokers',
        'Alesso',
        'Armin van Buuren',
        'Sara Landry',
        'Boris Brejcha',
        'Miss Monique',
        'Subtronics',
        'Afrojack',
        'Alan Walker',
        'Amelie Lens',
        'ARTBAT',
        'Disclosure',
        'Chase & Status',
        'Peggy Gou',
        'Mall Grab',
        'Ben Klock',
        'DJ Snake',
      ],
      Lollapalooza: [
        'Sabrina Carpenter',
        'Tyler the Creator',
        'Chappell Roan',
        'Lorde',
        'Doechii',
        'Deftones',
        'Skrillex',
        'Lewis Capaldi',
        'Turnstile',
        'Interpol',
        'Kygo',
        'Peggy Gou',
        'TV Girl',
        'Marina',
        'Djo',
        'Royel Otis',
        'KATSEYE',
        'Addison Rae',
      ],
      'Stagecoach Festival': [
        'Luke Combs',
        'Morgan Wallen',
        'Jelly Roll',
        'Lainey Wilson',
        'Zach Bryan',
        'Cody Johnson',
        'Chris Stapleton',
        'Miranda Lambert',
        'Kelsea Ballerini',
        'Thomas Rhett',
        'Old Dominion',
        'Ella Langley',
      ],
      "Festival d'été de Québec": [
        'Billy Joel',
        'Pearl Jam',
        'Scorpions',
        'Alanis Morissette',
        'Les Cowboys Fringants',
        'Keith Urban',
        'Hubert Lenoir',
      ],
      'Roskilde Festival': [
        'Nine Inch Nails',
        'Nick Cave',
        'Arcade Fire',
        'The National',
        'Björk',
        'Tyler the Creator',
        'FKA Twigs',
        'Wet Leg',
        'Spiritualized',
        'Fontaines D.C.',
        'Low',
      ],
      'Outside Lands Music Festival': [
        'Lorde',
        'Odesza',
        'Mumford & Sons',
        'Tame Impala',
        'HAIM',
        'Big Thief',
        'Japanese Breakfast',
        'Wet Leg',
        'Sudan Archives',
        'Arooj Aftab',
      ],
      'New Orleans Jazz and Heritage Festival': [
        'Stevie Nicks',
        'Earth Wind & Fire',
        'John Legend',
        'Dave Matthews Band',
        'Trombone Shorty',
        'Buddy Guy',
        'Irma Thomas',
        'Preservation Hall Jazz Band',
      ],
      'Electric Daisy Carnival Las Vegas': [
        'Skrillex',
        'Subtronics',
        'Fisher',
        'John Summit',
        'Rezz',
        'Slander',
        'GRiZ',
        'NGHTMRE',
        'Kaskade',
        'Deadmau5',
        'Sara Landry',
        'Excision',
        'Svdden Death',
        'Liquid Stranger',
      ],
      'Calgary Stampede': [
        'Keith Urban',
        'Thomas Rhett',
        'Dierks Bentley',
        'Luke Bryan',
        'Carrie Underwood',
        'Old Dominion',
        'Scotty McCreery',
        'Ella Langley',
      ],
      'Reading and Leeds Festival': [
        'Bring Me The Horizon',
        'Wet Leg',
        'The 1975',
        'Turnstile',
        'Enter Shikari',
        'Two Door Cinema Club',
        'Fontaines D.C.',
        'Frank Carter & The Rattlesnakes',
        'Lambrini Girls',
      ],
    };

    /* ══════════════════════════════════════
       MODE TABS
    ══════════════════════════════════════ */
    document.querySelectorAll('.mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document
          .querySelectorAll('.mode-tab')
          .forEach((t) => t.classList.remove('active'));
        document
          .querySelectorAll('.panel')
          .forEach((p) => p.classList.remove('active'));
        tab.classList.add('active');
        const panel = document.getElementById('panel-' + tab.dataset.mode);
        if (panel) panel.classList.add('active');
      });
    });

    /* ══════════════════════════════════════
       DROPDOWN MODE
    ══════════════════════════════════════ */
    const festivalSelect = document.getElementById('festival-select');
    const btnBuildDropdown = document.getElementById('btn-build-dropdown');

    if (festivalSelect && btnBuildDropdown) {
      festivalSelect.addEventListener('change', () => {
        btnBuildDropdown.disabled = !festivalSelect.value;
      });

      btnBuildDropdown.addEventListener('click', async () => {
        const festName = festivalSelect.value;
        if (!festName) return;
        await buildPlaylist(festName, FESTIVAL_ARTISTS[festName] || null);
      });
    }

    /* ══════════════════════════════════════
       POSTER UPLOAD — CLAUDE VISION
    ══════════════════════════════════════ */
    const uploadArea = document.getElementById('upload-area');
    const posterInput = document.getElementById('poster-input');
    const posterPreview = document.getElementById('poster-preview');
    const ocrStatus = document.getElementById('ocr-status');
    const artistsFoundSection = document.getElementById('artists-found-section');
    const artistChips = document.getElementById('artist-chips');
    const btnBuildPoster = document.getElementById('btn-build-poster');

    if (
      uploadArea &&
      posterInput &&
      posterPreview &&
      ocrStatus &&
      artistsFoundSection &&
      artistChips &&
      btnBuildPoster
    ) {
      uploadArea.addEventListener('dragover', (e) => {
        e.preventDefault();
        uploadArea.classList.add('drag-over');
      });
      uploadArea.addEventListener('dragleave', () =>
        uploadArea.classList.remove('drag-over'),
      );
      uploadArea.addEventListener('drop', (e) => {
        e.preventDefault();
        uploadArea.classList.remove('drag-over');
        const file = e.dataTransfer.files[0];
        if (file) handlePosterFile(file);
      });
      posterInput.addEventListener('change', () => {
        if (posterInput.files[0]) handlePosterFile(posterInput.files[0]);
      });
    }

    function handlePosterFile(file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (!posterPreview || !ocrStatus) return;
        posterPreview.src = e.target.result;
        posterPreview.style.display = 'block';
        ocrStatus.textContent = '🤖 Sending poster to AI…';
        extractArtistsFromImage(e.target.result, file.type || 'image/jpeg');
      };
      reader.readAsDataURL(file);
    }

    async function extractArtistsFromImage(dataUrl, mimeType) {
      try {
        const artists = await extractArtistsWithClaude(dataUrl, mimeType);
        displayDetectedArtists(artists);
      } catch (err) {
        console.error('[Claude Vision error]', err);
        if (ocrStatus) {
          ocrStatus.textContent =
            '⚠️ ' +
            (err.message ||
              'Could not read poster. Try a cleaner image or enter artists manually.');
        }
        showManualInput();
      }
    }

    async function extractArtistsWithClaude(dataUrl, mimeType) {
      if (ocrStatus) ocrStatus.textContent = '🤖 AI is reading your poster…';

      const res = await fetch('/api/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl, mimeType }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const msg =
          errData.error?.message || errData.error || `HTTP ${res.status}`;
        throw new Error('Vision API error: ' + msg);
      }

      const data = await res.json();
      const raw = data.choices?.[0]?.message?.content || '';

      const match = raw.match(/\[[\s\S]*\]/);
      if (!match) throw new Error('Unexpected response format from AI');

      const artists = JSON.parse(match[0]);
      if (!Array.isArray(artists)) throw new Error('Response was not an array');
      return artists.filter((a) => typeof a === 'string' && a.trim());
    }

    function displayDetectedArtists(artists) {
      if (!ocrStatus || !artistChips || !artistsFoundSection || !btnBuildPoster)
        return;

      if (!artists.length) {
        ocrStatus.textContent =
          '⚠️ No artist names detected. Try a higher-res image.';
        showManualInput();
        return;
      }
      detectedArtists = artists;
      ocrStatus.textContent = `✅ Detected ${artists.length} potential artists`;
      artistChips.innerHTML = '';
      artists.forEach((name) => {
        const chip = document.createElement('button');
        chip.className = 'chip selected';
        chip.textContent = name;
        chip.dataset.name = name;
        chip.addEventListener('click', () =>
          chip.classList.toggle('selected'),
        );
        artistChips.appendChild(chip);
      });
      artistsFoundSection.classList.remove('hidden');
      btnBuildPoster.disabled = false;
    }

    function showManualInput() {
      if (!btnBuildPoster) return;
      if (!document.getElementById('manual-artists')) {
        const wrap = document.createElement('div');
        wrap.className = 'mt-2';
        wrap.innerHTML = `
      <div class="section-label">Enter Artists Manually</div>
      <textarea id="manual-artists" placeholder="Type artist names, one per line…" style="width:100%;background:var(--card);border:2px solid var(--border);color:var(--white);font-family:var(--font-body);font-size:.9rem;padding:.8rem;border-radius:var(--radius-sm);resize:vertical;min-height:120px;"></textarea>
    `;
        const posterPanel = document.getElementById('panel-poster');
        if (posterPanel) {
          posterPanel.insertBefore(wrap, btnBuildPoster);
        }
        document
          .getElementById('manual-artists')
          ?.addEventListener('input', () => {
            const manual = document
              .getElementById('manual-artists')
              ?.value.trim();
            btnBuildPoster.disabled = !manual;
          });
      }
      btnBuildPoster.disabled = true;
    }

    if (btnBuildPoster) {
      btnBuildPoster.addEventListener('click', async () => {
        const selected = [
          ...document.querySelectorAll('#artist-chips .chip.selected'),
        ].map((c) => c.dataset.name);
        const manualText = document.getElementById('manual-artists')?.value;
        const manual = manualText
          ? manualText.split('\n').map((s) => s.trim()).filter(Boolean)
          : [];
        const artists = [...new Set([...selected, ...manual])];
        if (!artists.length) {
          showToast('Select at least one artist', 'error');
          return;
        }
        await buildPlaylist('Your Festival Poster', artists);
      });
    }

    /* ══════════════════════════════════════
       BUILD PLAYLIST
    ══════════════════════════════════════ */
    async function buildPlaylist(festivalName, artists) {
      const activePanelBtn = document.querySelector(
        '.panel.active .btn-primary',
      );
      const btn = activePanelBtn;
      if (!btn) return;

      btn.classList.add('loading');
      btn.disabled = true;

      trackUris = [];
      const tracks = [];

      try {
        let artistList = artists;

        if (!artistList || !artistList.length) {
          showToast('Searching Spotify for ' + festivalName + '…', '');
          artistList = await searchFestivalArtists(festivalName);
        }

        const total = Math.min(artistList.length, 16);
        for (let i = 0; i < total; i++) {
          const name = artistList[i];
          try {
            const artistTracks = await getArtistTopTracks(name);
            tracks.push(...artistTracks);
            trackUris.push(...artistTracks.map((t) => t.uri));
          } catch (e) {
            // skip artists not found
          }
        }

        if (!tracks.length) {
          showToast('No tracks found. Try different artists.', 'error');
          btn.classList.remove('loading');
          btn.disabled = false;
          return;
        }

        renderResults(festivalName, tracks);
        showToast(`✅ Built playlist with ${tracks.length} tracks!`, 'success');
      } catch (err) {
        showToast('Error: ' + err.message, 'error');
      }

      btn.classList.remove('loading');
      btn.disabled = false;
    }

    function renderResults(name, tracks) {
      const titleEl = document.getElementById('playlist-title');
      const subtitleEl = document.getElementById('playlist-subtitle');
      if (titleEl) titleEl.textContent = name;
      if (subtitleEl)
        subtitleEl.textContent = `${tracks.length} tracks · Various Artists`;

      const lower = name.toLowerCase();
      const emoji =
        lower.includes('blue') || lower.includes('jazz')
          ? '🎸'
          : lower.includes('electric') || lower.includes('tomorrow')
          ? '💿'
          : lower.includes('stage') || lower.includes('country')
          ? '🤠'
          : '🎵';
      const coverEl = document.getElementById('playlist-cover');
      if (coverEl) coverEl.textContent = emoji;

      const list = document.getElementById('track-list');
      if (list) {
        list.innerHTML = tracks
          .map(
            (t, i) => `
    <li class="track-item">
      <span class="track-num">${i + 1}</span>
      <img class="track-art" src="${t.image || ''}" onerror="this.src=''" alt="" />
      <div class="track-info">
        <div class="track-name">${escHtml(t.name)}</div>
        <div class="track-artist">${escHtml(t.artist)}</div>
      </div>
      <span class="track-dur">${t.duration}</span>
    </li>
  `,
          )
          .join('');
      }

      const resultsSection = document.getElementById('results-section');
      if (resultsSection) {
        resultsSection.classList.remove('hidden');
        resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }

    function escHtml(s) {
      return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    /* ══════════════════════════════════════
       SAVE TO SPOTIFY
    ══════════════════════════════════════ */
    const btnExport = document.getElementById('btn-export');
    if (btnExport) {
      btnExport.addEventListener('click', async () => {
        if (!trackUris.length) {
          showToast('No tracks to save', 'error');
          return;
        }
        const btn = btnExport;
        btn.disabled = true;
        btn.textContent = 'Creating playlist…';

        try {
          const name =
            document.getElementById('playlist-title')?.textContent || '';
          const playlist = await spotifyFetch(`/users/${userId}/playlists`, {
            method: 'POST',
            body: JSON.stringify({
              name: `🎪 ${name} — Festival Mix`,
              description: 'Created with Festival Playlist Builder',
              public: false,
            }),
          });
          for (let i = 0; i < trackUris.length; i += 100) {
            await spotifyFetch(`/playlists/${playlist.id}/tracks`, {
              method: 'POST',
              body: JSON.stringify({ uris: trackUris.slice(i, i + 100) }),
            });
          }
          showToast('🎉 Saved to Spotify!', 'success');
          btn.innerHTML =
            '<svg viewBox="0 0 24 24" style="width:20px;height:20px;fill:currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg> Saved to Spotify!';
        } catch (err) {
          showToast('Failed to save: ' + err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Save to Spotify';
        }
      });
    }

    /* ══════════════════════════════════════
       TOAST
    ══════════════════════════════════════ */
    let toastTimer;
    function showToast(msg, type = '') {
      const t = document.getElementById('toast');
      if (!t) return;
      t.textContent = msg;
      t.className = 'show ' + type;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        t.className = '';
      }, 3500);
    }

    /* ══════════════════════════════════════
       INIT
    ══════════════════════════════════════ */
    tryRestoreSession();
    handleCallback();
  }, []);

  return (
    <>
      <Head>
        <title>FestivalPlaylist — Build Your Festival Setlist</title>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1.0"
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </Head>

      <header>
        <div className="logo-badge">
          <svg viewBox="0 0 24 24">
            <path d="M12 3v10.55A4 4 0 1014 17V7h4V3h-6z" />
          </svg>
          FESTIVAL PLAYLIST BUILDER
        </div>
        <h1>
          BUILD YOUR
          <br />
          FESTIVAL
          <br />
          SETLIST
        </h1>
        <p className="header-sub">
          Upload a festival poster or pick a famous fest — we&apos;ll pull top
          tracks from every artist straight into Spotify.
        </p>
      </header>

      <div id="auth-section">
        <a id="spotify-login-btn" href="#" className="btn-spotify">
          <svg viewBox="0 0 24 24">
            <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
          </svg>
          Connect with Spotify
        </a>
        <p
          id="auth-status"
          className="mt-1"
          style={{ color: 'var(--muted)', fontSize: '.82rem' }}
        />
      </div>

      <main id="app" className="hidden">
        <div className="mode-tabs">
          <button className="mode-tab active" data-mode="dropdown">
            <span>🎪</span>Choose a Festival
          </button>
          <button className="mode-tab" data-mode="poster">
            <span>📸</span>Upload Poster
          </button>
        </div>

        <div className="panel active" id="panel-dropdown">
          <div className="section-label">Select Festival</div>
          <div className="festival-select-wrap">
            <select id="festival-select">
              <option value="">— Pick a 2026 festival —</option>
              <optgroup label="🇨🇦 Canada">
                <option value="Ottawa Bluesfest">
                  Ottawa Bluesfest — Jul 9–19 ✅
                </option>
                <option value="Osheaga Music and Arts Festival">
                  Osheaga (Montreal) — Jul 31–Aug 2 ⏳
                </option>
                <option value="Festival d'été de Québec">
                  Festival d&apos;été de Québec ⏳
                </option>
                <option value="Calgary Stampede">Calgary Stampede ⏳</option>
              </optgroup>
              <optgroup label="🇺🇸 United States">
                <option value="Coachella Valley Music and Arts Festival">
                  Coachella — Apr 10–19 ✅
                </option>
                <option value="Bonnaroo Music and Arts Festival">
                  Bonnaroo — Jun 11–14 ✅
                </option>
                <option value="Lollapalooza">
                  Lollapalooza (South America) ✅
                </option>
                <option value="Stagecoach Festival">Stagecoach ⏳</option>
                <option value="Electric Daisy Carnival Las Vegas">
                  Electric Daisy Carnival ⏳
                </option>
                <option value="Outside Lands Music Festival">
                  Outside Lands (SF) ⏳
                </option>
                <option value="New Orleans Jazz and Heritage Festival">
                  Jazz Fest (New Orleans) ⏳
                </option>
              </optgroup>
              <optgroup label="🌍 International">
                <option value="Tomorrowland Belgium">
                  Tomorrowland — Jul 17–26 ✅
                </option>
                <option value="Reading and Leeds Festival">
                  Reading &amp; Leeds ⏳
                </option>
                <option value="Roskilde Festival">
                  Roskilde (Denmark) ⏳
                </option>
              </optgroup>
            </select>
          </div>
          <p
            style={{
              color: 'var(--muted)',
              fontSize: '.78rem',
              marginTop: '.4rem',
            }}
          >
            ✅ 2026 lineup confirmed &nbsp;·&nbsp; ⏳ Lineup TBA — uses most
            recent known artists
          </p>
          <button className="btn-primary" id="btn-build-dropdown" disabled>
            <span className="btn-text">BUILD PLAYLIST</span>
            <div className="spinner" />
          </button>
        </div>

        <div className="panel" id="panel-poster">
          <div className="section-label">Upload Poster</div>

          <div className="upload-area" id="upload-area">
            <input type="file" id="poster-input" accept="image/*" />
            <div className="upload-icon">🎭</div>
            <div style={{ fontWeight: 600 }}>Drop your festival poster here</div>
            <div className="upload-hint">
              or tap to browse — JPG, PNG, WEBP supported
            </div>
          </div>
          <img id="poster-preview" alt="Poster preview" />
          <div id="ocr-status" />

          <div
            className="artists-detected hidden"
            id="artists-found-section"
          >
            <div className="section-label mt-2">Artists Detected</div>
            <p
              style={{
                color: 'var(--muted)',
                fontSize: '.82rem',
                marginBottom: '.5rem',
              }}
            >
              Tap to select / deselect artists for your playlist.
            </p>
            <div className="chip-cloud" id="artist-chips" />
          </div>

          <button className="btn-primary" id="btn-build-poster" disabled>
            <span className="btn-text">BUILD PLAYLIST FROM POSTER</span>
            <div className="spinner" />
          </button>
        </div>

        <section id="results-section" className="hidden">
          <div className="section-label">Your Festival Playlist</div>
          <div className="playlist-meta">
            <div className="playlist-cover" id="playlist-cover">
              🎵
            </div>
            <div className="playlist-info">
              <h2 id="playlist-title">Festival Playlist</h2>
              <p id="playlist-subtitle">0 tracks</p>
            </div>
          </div>
          <ul className="track-list" id="track-list" />
          <button className="btn-export" id="btn-export">
            <svg viewBox="0 0 24 24">
              <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
            </svg>
            Save to Spotify
          </button>
        </section>
      </main>

      <div id="toast" />

      <footer>
        <p>
          Powered by{' '}
          <a
            href="https://developer.spotify.com"
            target="_blank"
            rel="noreferrer"
          >
            Spotify Web API
          </a>{' '}
          &nbsp;·&nbsp; Inspired by{' '}
          <a href="https://ottawabluesfest.ca" target="_blank" rel="noreferrer">
            Ottawa Bluesfest
          </a>
        </p>
        <p className="mt-1">
          Festival Playlist Builder — for music lovers everywhere 🎸
        </p>
      </footer>

      <style jsx global>{`
        :root {
          --black: #0a0a0f;
          --dark: #12121a;
          --card: #1a1a26;
          --border: #2a2a3a;
          --blue: #1a6aff;
          --blue-glow: rgba(26, 106, 255, 0.35);
          --red: #e8222e;
          --yellow: #f5c518;
          --white: #f0f0f8;
          --muted: #7070a0;
          --radius: 14px;
          --radius-sm: 8px;
          --font-display: 'Bebas Neue', sans-serif;
          --font-body: 'Space Grotesk', 'Inter', sans-serif;
        }

        *,
        *::before,
        *::after {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }

        html {
          scroll-behavior: smooth;
        }

        body {
          background: var(--black);
          color: var(--white);
          font-family: var(--font-body);
          min-height: 100dvh;
          overflow-x: hidden;
        }

        header {
          position: relative;
          background: linear-gradient(180deg, #000 0%, var(--black) 100%);
          text-align: center;
          padding: 2.5rem 1.5rem 2rem;
          overflow: hidden;
        }
        header::before {
          content: '';
          position: absolute;
          inset: 0;
          background:
            radial-gradient(
              ellipse 60% 40% at 50% -10%,
              rgba(26, 106, 255, 0.4) 0%,
              transparent 70%
            ),
            radial-gradient(
              ellipse 40% 30% at 20% 100%,
              rgba(232, 34, 46, 0.25) 0%,
              transparent 60%
            ),
            radial-gradient(
              ellipse 40% 30% at 80% 100%,
              rgba(245, 197, 24, 0.2) 0%,
              transparent 60%
            );
          pointer-events: none;
        }
        .logo-badge {
          display: inline-flex;
          align-items: center;
          gap: 0.5rem;
          background: var(--red);
          color: #fff;
          font-family: var(--font-display);
          font-size: 0.75rem;
          letter-spacing: 0.12em;
          padding: 0.3rem 0.8rem;
          border-radius: 4px;
          margin-bottom: 1rem;
        }
        .logo-badge svg {
          width: 14px;
          height: 14px;
          fill: currentColor;
        }
        h1 {
          font-family: var(--font-display);
          font-size: clamp(2.8rem, 10vw, 5.5rem);
          line-height: 0.95;
          letter-spacing: 0.03em;
          background: linear-gradient(
            135deg,
            #fff 0%,
            var(--blue) 50%,
            var(--yellow) 100%
          );
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
          background-clip: text;
          margin-bottom: 0.6rem;
        }
        .header-sub {
          color: var(--muted);
          font-size: 0.95rem;
          max-width: 480px;
          margin: 0 auto 1.8rem;
          line-height: 1.5;
        }

        #auth-section {
          text-align: center;
          padding: 1rem 1.5rem;
        }
        .btn-spotify {
          display: inline-flex;
          align-items: center;
          gap: 0.65rem;
          background: #1db954;
          color: #000;
          font-family: var(--font-body);
          font-weight: 700;
          font-size: 1rem;
          border: none;
          border-radius: 50px;
          padding: 0.85rem 2rem;
          cursor: pointer;
          transition: transform 0.15s, box-shadow 0.15s;
          text-decoration: none;
        }
        .btn-spotify:hover {
          transform: scale(1.04);
          box-shadow: 0 0 20px rgba(29, 185, 84, 0.5);
        }
        .btn-spotify svg {
          width: 22px;
          height: 22px;
          fill: currentColor;
        }

        main {
          max-width: 900px;
          margin: 0 auto;
          padding: 0 1rem 4rem;
        }

        .section-label {
          font-family: var(--font-display);
          font-size: 1.3rem;
          letter-spacing: 0.06em;
          color: var(--yellow);
          margin-bottom: 0.8rem;
          display: flex;
          align-items: center;
          gap: 0.5rem;
        }
        .section-label::after {
          content: '';
          flex: 1;
          height: 1px;
          background: var(--border);
        }

        .mode-tabs {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 0.5rem;
          margin: 2rem 0 1.5rem;
        }
        .mode-tab {
          background: var(--card);
          border: 2px solid var(--border);
          color: var(--muted);
          font-family: var(--font-body);
          font-weight: 600;
          font-size: 0.9rem;
          padding: 0.9rem;
          border-radius: var(--radius-sm);
          cursor: pointer;
          transition: all 0.2s;
          text-align: center;
        }
        .mode-tab.active {
          border-color: var(--blue);
          color: var(--white);
          background: rgba(26, 106, 255, 0.12);
          box-shadow: 0 0 12px var(--blue-glow);
        }
        .mode-tab span {
          display: block;
          font-size: 1.4rem;
          margin-bottom: 0.2rem;
        }

        .panel {
          display: none;
        }
        .panel.active {
          display: block;
        }

        .festival-select-wrap {
          position: relative;
          margin-bottom: 1rem;
        }
        .festival-select-wrap select {
          width: 100%;
          background: var(--card);
          border: 2px solid var(--border);
          color: var(--white);
          font-family: var(--font-body);
          font-size: 1rem;
          padding: 0.9rem 3rem 0.9rem 1rem;
          border-radius: var(--radius-sm);
          appearance: none;
          cursor: pointer;
          transition: border-color 0.2s;
        }
        .festival-select-wrap select:focus {
          outline: none;
          border-color: var(--blue);
        }
        .festival-select-wrap::after {
          content: '▾';
          position: absolute;
          right: 1rem;
          top: 50%;
          transform: translateY(-50%);
          color: var(--muted);
          pointer-events: none;
        }
        select option {
          background: #1a1a26;
        }

        .upload-area {
          border: 2px dashed var(--border);
          border-radius: var(--radius);
          padding: 3rem 1.5rem;
          text-align: center;
          cursor: pointer;
          transition: all 0.2s;
          background: var(--card);
          position: relative;
        }
        .upload-area:hover,
        .upload-area.drag-over {
          border-color: var(--blue);
          background: rgba(26, 106, 255, 0.07);
        }
        .upload-area input[type='file'] {
          position: absolute;
          inset: 0;
          opacity: 0;
          cursor: pointer;
          width: 100%;
          height: 100%;
        }
        .upload-icon {
          font-size: 3rem;
          margin-bottom: 0.8rem;
        }
        .upload-hint {
          color: var(--muted);
          font-size: 0.85rem;
          margin-top: 0.4rem;
        }
        #poster-preview {
          width: 100%;
          max-height: 360px;
          object-fit: contain;
          border-radius: var(--radius-sm);
          margin-top: 1rem;
          display: none;
        }
        #ocr-status {
          margin-top: 0.75rem;
          font-size: 0.85rem;
          color: var(--muted);
          min-height: 1.2em;
        }

        .artists-detected {
          margin-top: 1.2rem;
        }
        .chip-cloud {
          display: flex;
          flex-wrap: wrap;
          gap: 0.5rem;
          margin-top: 0.6rem;
        }
        .chip {
          display: inline-flex;
          align-items: center;
          gap: 0.35rem;
          background: var(--dark);
          border: 1.5px solid var(--border);
          color: var(--white);
          font-size: 0.82rem;
          font-weight: 500;
          padding: 0.3rem 0.7rem;
          border-radius: 50px;
          cursor: pointer;
          transition: all 0.15s;
          user-select: none;
        }
        .chip.selected {
          background: rgba(26, 106, 255, 0.2);
          border-color: var(--blue);
          color: var(--blue);
        }
        .chip.selected::after {
          content: ' ✓';
        }

        .btn-primary {
          width: 100%;
          background: linear-gradient(
            135deg,
            var(--blue) 0%,
            #0050cc 100%
          );
          color: #fff;
          font-family: var(--font-display);
          font-size: 1.4rem;
          letter-spacing: 0.05em;
          border: none;
          border-radius: var(--radius-sm);
          padding: 1rem;
          cursor: pointer;
          margin-top: 1.2rem;
          transition: all 0.2s;
          position: relative;
          overflow: hidden;
        }
        .btn-primary:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 24px var(--blue-glow);
        }
        .btn-primary:disabled {
          opacity: 0.5;
          cursor: not-allowed;
          transform: none;
        }
        .btn-primary .spinner {
          display: none;
          width: 18px;
          height: 18px;
          border: 2.5px solid rgba(255, 255, 255, 0.3);
          border-top-color: #fff;
          border-radius: 50%;
          animation: spin 0.7s linear infinite;
          margin: 0 auto;
        }
        .btn-primary.loading .btn-text {
          display: none;
        }
        .btn-primary.loading .spinner {
          display: inline-block;
        }
        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }

        #results-section {
          margin-top: 2.5rem;
        }
        .playlist-meta {
          display: flex;
          align-items: flex-start;
          gap: 1rem;
          background: var(--card);
          border: 1.5px solid var(--border);
          border-radius: var(--radius);
          padding: 1.2rem;
          margin-bottom: 1.5rem;
        }
        .playlist-cover {
          width: 80px;
          height: 80px;
          border-radius: var(--radius-sm);
          background: linear-gradient(135deg, var(--blue), var(--red));
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 2rem;
        }
        .playlist-info h2 {
          font-family: var(--font-display);
          font-size: 1.5rem;
          letter-spacing: 0.04em;
        }
        .playlist-info p {
          color: var(--muted);
          font-size: 0.85rem;
          margin-top: 0.2rem;
        }

        .track-list {
          list-style: none;
        }
        .track-item {
          display: flex;
          align-items: center;
          gap: 0.9rem;
          padding: 0.75rem 0.5rem;
          border-bottom: 1px solid var(--border);
          transition: background 0.15s;
          border-radius: var(--radius-sm);
        }
        .track-item:hover {
          background: rgba(255, 255, 255, 0.03);
        }
        .track-num {
          color: var(--muted);
          font-size: 0.8rem;
          width: 20px;
          text-align: center;
          flex-shrink: 0;
        }
        .track-art {
          width: 44px;
          height: 44px;
          border-radius: 6px;
          object-fit: cover;
          flex-shrink: 0;
          background: var(--dark);
        }
        .track-info {
          flex: 1;
          min-width: 0;
        }
        .track-name {
          font-weight: 600;
          font-size: 0.9rem;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .track-artist {
          color: var(--muted);
          font-size: 0.78rem;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .track-dur {
          color: var(--muted);
          font-size: 0.78rem;
          flex-shrink: 0;
        }

        .btn-export {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.6rem;
          width: 100%;
          background: #1db954;
          color: #000;
          font-family: var(--font-body);
          font-weight: 700;
          font-size: 1rem;
          border: none;
          border-radius: var(--radius-sm);
          padding: 0.9rem;
          cursor: pointer;
          margin-top: 1.2rem;
          transition: all 0.2s;
        }
        .btn-export:hover {
          box-shadow: 0 6px 20px rgba(29, 185, 84, 0.4);
          transform: translateY(-1px);
        }
        .btn-export svg {
          width: 20px;
          height: 20px;
          fill: currentColor;
        }

        #toast {
          position: fixed;
          bottom: 1.5rem;
          left: 50%;
          transform: translateX(-50%) translateY(80px);
          background: var(--card);
          border: 1.5px solid var(--border);
          color: var(--white);
          padding: 0.75rem 1.5rem;
          border-radius: 50px;
          font-size: 0.9rem;
          font-weight: 500;
          z-index: 999;
          transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
          white-space: nowrap;
          max-width: calc(100vw - 2rem);
        }
        #toast.show {
          transform: translateX(-50%) translateY(0);
        }
        #toast.success {
          border-color: #1db954;
          color: #1db954;
        }
        #toast.error {
          border-color: var(--red);
          color: var(--red);
        }

        footer {
          text-align: center;
          padding: 2rem 1rem;
          color: var(--muted);
          font-size: 0.75rem;
          border-top: 1px solid var(--border);
        }
        footer a {
          color: var(--blue);
          text-decoration: none;
        }

        .hidden {
          display: none !important;
        }
        .mt-1 {
          margin-top: 0.5rem;
        }
        .mt-2 {
          margin-top: 1rem;
        }
      `}</style>
    </>
  );
}

