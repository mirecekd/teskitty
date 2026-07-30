# Handoff prompt pro dalšího agenta

Zkopíruj celý text níže (od dělící linky) jako první zprávu novému agentovi.

---

## Kontext

Pracuješ na projektu **Teskitty** v `/home/mirdvorak/DEVEL/teskitty`. Je to
hlasový asistent v duchu KITTa z Knight Ridera pro **webový prohlížeč v Tesle**.
Vizuálně místo KITTova voiceboxu svítí **Tesla logo** poskládané z LED segmentů,
které reaguje na zvuk.

**Nejdřív si přečti `memory-bank/`** - všech 6 souborů. Je tam kompletní kontext
včetně pastí, na které jsem narazil. Pozor: `list_files` tu složku někdy
nevypíše, ale **existuje** - nespoléhej na výpis, přečti ji.

## Co je hotové

**Iterace 1 - diagnostika, test v autě PROŠEL.** WebRTC i mikrofon v Tesla
prohlížeči fungují (fáze 3 a 5 zelené). Diagnostika zůstává na **`/testing`**,
záměrně **bez odkazu z hlavní stránky** - za jízdy se test nemá spustit omylem.

**Iterace 2 - hlas, hotová v kódu, v autě NEOTESTOVANÁ.** Postavená na
**Gemini Live přes Strands bidi**, ne na OpenAI Realtime.

```
[ Tesla ]                    [ teskitty ]                 [ Gemini Live ]
 mikrofon  == WS PCM 16k ==>  Strands BidiAgent  == WS ==>  gemini-3.1-flash
 KITT LED  <== WS PCM 24k ==  app/voice.py                  server-side VAD
                                    |                       barge-in
                                    v
                             [ MCP servery ]  tooly bezi TADY
```

Audio jde přes náš backend, protože **MCP tooly se vykonávají u nás** - model se
dozví jen jména funkcí a argumenty, token neopustí server. Cenou jsou dva hopy
a tedy vyšší latence.

Nové soubory: `app/voice.py`, `app/prompt.py`, `static/kitt.js`,
`static/kitt-audio.js`, `mcp_servers.json`, `scripts/spike_bidi.py`,
`scripts/smoke_ws.py`.

## Co je skutečně ověřené (ne odhad)

- Čeština v native-audio výstupu funguje (`speech_config.language_code=cs-CZ`).
- Audio se vrací: 159 kB PCM za jeden tah přes `WS /ws/voice`.
- MCP tool proběhl end-to-end: `aws___get_regional_availability`.
- Persona drží: sarkasmus, "Michaeli", stručnost.
- Docker build, nasazení, `https://kitt.mirecek.org` odpovídá (nginx proxy,
  platný cert), kontejner `Up (healthy)`.
- WS autorizace oboustranně: bez cookie **403**, s cookie **`ready`**.

Opakovatelné testy: `.venv/bin/python scripts/spike_bidi.py` (mimo aplikaci),
`.venv/bin/python scripts/smoke_ws.py` (proti běžícímu serveru).

## Opravená bezpečnostní díra - přečti si to

`WS /ws/voice` byl **z internetu otevřený bez přihlášení**.
`BaseHTTPMiddleware` zpracovává jen `http` scope, takže `websocket` scope
`AuthMiddleware` minul, i když má `/ws` v `API_PATHS`. Kdokoli mohl utrácet
Gemini kvótu. Opraveno `is_authorised(ws)` přímo v handleru.

**Každý nový WS endpoint si tu kontrolu musí zavolat sám.**

## Tvůj další krok

**Vyzkoušet hlas v autě.** Od stolu se nezjistí:

1. Latence a stabilita WebSocketu na LTE za jízdy. **Hlavní riziko** - WebRTC
   bylo původně zvolené právě pro odolnost proti jitteru a ten argument teď
   neplatí.
2. Jestli `echoCancellation` v Tesle utlumí KITTův vlastní hlas z reproduktorů.
   Pokud ne, bude si skákat do řeči sám.
3. Jestli barge-in funguje v akustice jedoucího auta.

Nasazení: `docker compose up -d --build`, pak koukej na `https://kitt.mirecek.org`
(proxy míří na `dev.mirecek.org:5443`). Přesun na Pi 4 až po přechodu na GitHub
build - teď to neřeš.

## Iterace 3 (Home Assistant)

Přidat HA do `mcp_servers.json` (jeho `/api/mcp`, streamable HTTP) nebo vlastní
`@tool` funkce s whitelistem. **KITT vědomě nedostane funkce na zámky, dveře,
jízdu a nabíjení.**

## Rozhodnutí, která nerozporuj bez důvodu

- **Gemini Live přes Strands bidi** - explicitní přání uživatele mít Strands
  agenta s lokálními MCP servery. `strands-agents` je **pinnutý na 1.50.2**,
  protože bidi je `experimental` a API se může pohnout bez deprecation cyklu.
- **Audio přes náš backend**, ne přímo do Googlu - jinak by tooly nemohly běžet
  u nás. OpenAI zůstává jako alternativa (`BidiOpenAIRealtimeModel`), přepnutí
  je otázka jednoho modulu.
- **Gemini API direct, ne Vertex** - na Vertexu čeština v seznamu jazyků pro
  native audio není.
- **Server-side VAD modelu**, ne client-side RMS práh. V jedoucím autě by ruční
  práh falešně přerušoval při každém prasknutí kol.
- **`ScriptProcessor`, ne `AudioWorklet`** - v Tesla Chromiu spolehlivější.
- **Resampling na klientovi** - `sampleRate` v `getUserMedia` je jen hint, který
  Chromium ignoruje; `audioCtx.sampleRate` bude 48 kHz. Live API chce 16 kHz
  vstup a vrací 24 kHz.
- **`network_mode: host`** kvůli aiortc (efemérní UDP porty pro RTP).
- **Diagnostika na `/testing` bez odkazu.** Bezpečnost dělá login, ne
  neuhádnutelná URL - to je jen ochrana proti omylu za jízdy.

## Pasti ve Strands, na které jsem narazil

**1. `MCPClient` je `ToolProvider`.** Agent si spojení otevírá sám přes
`load_tools()`. Když navíc zavoláš `client.start()` ručně, druhý connect selže na
`"the client session is currently running"` a agent kvůli `continue_on_error`
**potichu pokračuje bez toolů** - vypadá to jako úspěšný běh. Klienty jen předat
do `BidiAgent(tools=...)`.

**2. Default `model_id` v `BidiGeminiLiveModel` je vyřazené ID**
(`gemini-2.5-flash-native-audio-preview-09-2025`). Model se musí zadat
explicitně - proto je v `config.py`.

**3. `BidiAudioStreamEvent` má atribut `audio`** (base64 string), ne `audio_data`.

## Chyby v `teskitty.pdf`, na které nenavazuj

Gemini si vymyslelo zprávu `assist_pipeline/pipeline/abort` (v Home Assistantu
neexistuje). V kódu má syntaktickou chybu `async Function` s velkým F. A staví
přerušování na ručním RMS prahu - viz výše.

Obecně pozor na neaktuální tutoriály: `gpt-4o-realtime-preview` vypnut
7. 5. 2026, Beta interface `OpenAI-Beta: realtime=v1` zrušen 12. 5. 2026.
Užitečný trik: **`.md` za URL** na `developers.openai.com/api/docs/...` vrátí
čistý markdown.

## Konvence projektu (z `.clinerules`)

- **Žádné emoji ani UTF ikony v kódu.**
- Python i JS soubory **pod 8 kB**.
- Dokumentace v markdownu s prázdnými řádky kolem nadpisů, bloků a odrážek.
- Soubory needituj přes shell (`sed`, `python`), ale nástroji editoru.
- Repo je `mirecekd/teskitty`, MIT licence, multi-arch Docker build v GH Actions
  (cílová platforma **arm64** kvůli Pi 4 - dosud neověřeno).
- Frontend je záměrně bez frameworku a bez build stepu.
