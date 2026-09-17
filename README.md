# Teskitty

Hlasový asistent pro Tesla prohlížeč v duchu KITTa z Knight Ridera. Místo KITTova
voiceboxu ale svítí **Tesla logo**, poskládané z LED segmentů, které reaguje na
zvuk. Mluví česky, sarkasticky a stručně - v autě nikdo nechce esej.

<div align="center">

[!["Buy Me A Coffee"](https://www.buymeacoffee.com/assets/img/custom_images/orange_img.png)](https://www.buymeacoffee.com/mirecekdg) [!["PayPal.me"](https://www.paypalobjects.com/en_US/i/btn/btn_donateCC_LG.gif)](https://www.paypal.com/donate/?business=LJ5ZF7Q9KMTRW&no_recurring=0&currency_code=USD)

</div>

## Stav projektu

- [x] **Iterace 1** - KITT vizualizér a diagnostika WebRTC / mikrofonu.
      **Test v autě prošel** - mikrofon i `getUserMedia` v Tesle fungují.
      Diagnostické stránky byly poté odstraněny, splnily účel.
- [x] **Iterace 2** - full-duplex hlas přes **Gemini Live (přímé google-genai
      SDK)**, KITT persona česky, MCP tooly. Funguje od stolu, **v autě
      neotestováno**.
- [ ] **Iterace 3** - Home Assistant a entity auta jako nástroje.

## URL aplikace

| URL | Metoda | Auth | K čemu |
| --- | --- | --- | --- |
| `/` | GET | ano | hlavní obrazovka KITTa - ta, kterou používá auto |
| `/voicetest` | GET | ano | ladicí stránka hlasu (viz níže), bez odkazu z UI |
| `/ws/voice` | WebSocket | ano | full-duplex audio most auto <-> Gemini Live |
| `/login` | GET/POST | ne | přihlašovací formulář, nastaví roční cookie |
| `/logout` | GET | ne | smaže session cookie |
| `/health` | GET | ne | healthcheck pro Docker / monitoring |
| `/static/*` | GET | ne | statické soubory (JS, CSS, favicon) |

Bez přihlášení jsou dostupné jen `/login`, `/logout`, `/health` a `/static/`.
Stránky přesměrují na `/login`; nepřihlášený WebSocket se zavře s kódem 1008.

### /voicetest - ladění hlasu od stolu

Není odkazovaná z UI - za jízdy se nemá nic spustit omylem. Je chráněná stejným
přihlášením; neuhádnutelná URL sama o sobě není bezpečnostní opatření.

Ukazuje **každý řídicí rámec** (`ready`, `speaking`, `listening`,
`interrupted`, `tool`, `transcript`), časování příchozího zvuku a stav
přehrávací fronty. Hlavně ale **jde řídit psaním**: napíšeš text, odejde po
WebSocketu jako uživatelský vstup a odpověď přijde hlasem. Celý řetězec
(server <-> Gemini <-> MCP <-> přehrávání) tedy otestuješ **bez mikrofonu
a bez sezení v autě**.

Co na ní sledovat:

- **"audio dohrano"** v logu - jediná značka, která říká, kdy reproduktor
  skutečně ztichl (časy u `assistant:` řádků jsou příjem po WS, ne přehrávání).
- **Vypínač half-duplexu** - dovolí zkoušet barge-in odděleně od mikrofonu.

Totéž z CLI: `scripts/smoke_ws.py` - end-to-end test proti běžícímu serveru
(audio + tool call), spouští se `.venv/bin/python scripts/smoke_ws.py`.

## Protokol /ws/voice

Prohlížeč posílá:

- **binární rámce** - mono PCM 16-bit, 16 kHz (mikrofon)
- **JSON** `{"type": "text", "text": "..."}` - textový vstup (voicetest)

Server posílá:

- **binární rámce** - mono PCM 16-bit, 24 kHz, v blocích ~0,5 s
- **JSON** řídicí rámce:

| type | Význam |
| --- | --- |
| `ready` | session ke Gemini stojí, můžeš mluvit |
| `speaking` | začátek odpovědi; nese `turn` a `sample_rate` |
| `listening` | konec odpovědi (po posledním audio bloku) |
| `interrupted` | barge-in - klient má zahodit nepřehraný zvuk |
| `transcript` | přepis (`role`: `assistant` i `user`) |
| `tool` | model volá MCP nástroj (`name`) |
| `error` | chyba session |

## Jak hlas funguje

Audio neteče z auta přímo do Googlu, ale **přes náš backend**:

```
[ Tesla ]                    [ teskitty ]                  [ Gemini Live ]
 mikrofon  == WS PCM 16k ==>  app/voice.py     == WS ==>    gemini-3.1-flash
 KITT LED  <== WS PCM 24k ==  (google-genai)                server-side VAD
                                    |                       barge-in
                                    v
                             [ MCP servery ]
                              tooly bezi TADY
```

Ten mezikrok je záměrný: **MCP tooly se vykonávají u nás**, takže model se dozví
jen jména funkcí a argumenty a žádný token neopustí server. Cenou jsou dva hopy
a tedy vyšší latence než u přímého spojení.

Barge-in a detekci řeči řeší **model server-side**. Ruční RMS práh v prohlížeči
by v jedoucím autě falešně přerušoval při každém prasknutí kol.

Přímé `google-genai` SDK dává explicitní signály Live API
(`server_content.interrupted`, `server_content.turn_complete`,
`response.tool_call`), takže hranice tahů nejsou odhad. Audio se na serveru
skládá do **bloků ~0,5 s** - řeč začíná hrát téměř okamžitě a prohlížeč přitom
plánuje jen hrstku větších bufferů místo desítek drobných chunků.

### MCP servery

`mcp_servers.json` je standardní `mcpServers` formát; `app/mcp_tools.py` z něj
připojí servery (zatím streamable HTTP) a jejich tooly vystaví Geminimu jako
function declarations:

```json
{
  "mcpServers": {
    "aws-knowledge": {
      "url": "https://knowledge-mcp.global.api.aws",
      "transport": "streamable-http",
      "continue_on_error": true
    }
  }
}
```

Soubor je v compose připojený jako volume, takže přidání serveru nevyžaduje
rebuild. Home Assistant MCP používá `HA_URL` a `HA_TOK` pouze lokálně v
kontejneru; Gemini dostává jen deklarace povolených funkcí a jejich výsledky.
`allowed_tools` a `tool_policies.allowed_names` v `mcp_servers.json` omezují
T.M.Y. na vybrané senzory, klima, garážová vrata a bránu. Rozbitý MCP server
hlasového asistenta nepoloží - T.M.Y. jen přijde o nástroje.

### Half-duplex

`static/kitt.js` má `HALF_DUPLEX = true`: dokud TMY mluví, mikrofon je zavřený.
Full-duplex test v autě selhal kvůli self-echu, takže barge-in je vědomě
vypnutý a half-duplex je podporovaný režim.

## Nasazení

Běží v Dockeru za nginx proxy managerem, stejně jako ostatní služby.

```bash
git clone https://github.com/mirecekd/teskitty.git
cd teskitty
cp .env.example .env
# nastav GEMINI_API_KEY
# nastav AUTH_USERNAME a AUTH_PASSWORD - povinne, pokud to vystavis do internetu
docker compose up -d
```

Aplikace poslouchá na `0.0.0.0:5010` (HTTP) nebo `5443` (HTTPS), proxy směřuje
`https://kitt.mirecek.org` na tento port.

## Přihlášení, které vydrží

Protože je aplikace dostupná z internetu, chrání ji přihlášení cookie
(`AUTH_USERNAME` + `AUTH_PASSWORD` v `.env`). Bez nastavených údajů je přístup
otevřený - vhodné jen pro lokální vývoj.

Zásadní detail: podpisový secret se ukládá do `data/.session_secret`
(práva 600), takže:

- přihlášení platí **rok** (`SESSION_DAYS`),
- **přežije restart i redeploy** kontejneru,
- v Tesle zadáváš heslo jednou, ne po každém update.

Volume `./data:/app/data` je proto pro perzistenci nutný.

## HTTPS

`getUserMedia` nefunguje mimo secure context, takže na plain HTTP se mikrofon
vyzkoušet nedá (kromě `localhost`). Dvě cesty:

**A) HTTPS přímo z kontejneru** - pro rychlé testování. `USE_HTTPS=true` v `.env`
a entrypoint si při prvním startu vygeneruje self-signed certifikát:

```bash
USE_HTTPS=true
PORT=5443
PUBLIC_IP=1.2.3.4          # zapise se do SAN certifikatu
PUBLIC_DOMAIN=kitt.example # totez, pokud mas domenu
```

Certifikát se ukládá do volume `./certs`, takže se **znovu negeneruje** a
varování v prohlížeči odklikáváš jen jednou. Desktop prohlížeč pustí dál po
"Advanced -> Proceed", ale **Tesla self-signed cert nejspíš odmítne úplně**.

**B) Reverse proxy s platným certem** - pro auto. `USE_HTTPS=false`, kontejner
jede na HTTP a TLS řeší nginx proxy manager / Caddy na veřejné doméně. Tohle je
jediná varianta, u které je jisté, že Tesla nebude protestovat.

## Vývoj lokálně

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --reload --port 5010
```

`http://127.0.0.1:5010` funguje včetně mikrofonu, protože `localhost` je pro
prohlížeč secure context. End-to-end kontrola bez prohlížeče:

```bash
AUTH_USERNAME= AUTH_PASSWORD= .venv/bin/uvicorn app.main:app --port 5010 &
.venv/bin/python scripts/smoke_ws.py
```

## Struktura

```
app/
  main.py          FastAPI: /, /voicetest, /login, /ws/voice, /health
  config.py        konfigurace z env
  auth.py          cookie login s perzistentnim secretem + is_authorised()
  voice.py         WS <-> Gemini Live (google-genai), tahy, barge-in
  mcp_tools.py     MCPToolRouter: MCP servery -> Gemini function declarations
  prompt.py        KITT persona (ladi se podle sluchu po kazde jizde)
static/
  index.html       hlasovy klient (hlavni obrazovka)
  voicetest.html   ladeni hlasu, bez odkazu odjinud
  voicetest.js     harness: ridici ramce, casovani, psani bez mikrofonu
  login.html
  tesla-led.js     generator LED mrizky ve tvaru Tesla T
  visualizer.js    AnalyserNode -> LED, stavy
  kitt.js          WS spojeni, ridi vizualizer
  kitt-audio.js    mikrofon 48k->16k, prehravani 24k, barge-in flush
  kitt-player.js   prehravac v3: AudioBufferSourceNode + monotonni playhead
  style.css
scripts/
  smoke_ws.py      end-to-end test /ws/voice proti bezicimu serveru

mcp_servers.json   seznam MCP serveru (volume, bez rebuildu)
```

Frontend je záměrně bez frameworku a bez build stepu. Vrstvy jsou oddělené:
`tesla-led.js` zná jen geometrii, `visualizer.js` jen zobrazování, `kitt.js` jen
spojení.

## Vizualizér

Logo je kreslené jako SVG rects, ne obrázek - zůstává ostré v jakémkoli
rozlišení a každá LED je adresovatelná zvlášť. Frekvenční pásma se mapují na
části značky:

- **dřík** - celková úroveň, svítí zdola nahoru (hlavní ukazatel)
- **břevno** - basy a středy, roste od středu ven
- **oblouček** - výšky

Stavy: *idle* (pomalý KITT sweep), *listening* (oranžová), *speaking*
(červená se září), *error*.

## Volba modelu

Zvoleno **Gemini Live přes přímé `google-genai` SDK**. Původně běželo přes
Strands `experimental.bidi`, ale ta vrstva tajila signály Live API (konec tahu,
přerušení) a hranice tahů se musely odhadovat - přímé SDK je dává explicitně
a MCP tooly se obsluhují ručně v `app/mcp_tools.py`.

| | Gemini Live (použito) | OpenAI Realtime |
| --- | --- | --- |
| Stav | preview (GA neexistuje) | GA |
| Model | `gemini-3.1-flash-live-preview` | `gpt-realtime-1.5` |
| Čeština v audio výstupu | **ano** (Gemini API, ne Vertex) | ano |
| Server-side VAD + barge-in | ano | ano |

Konfigurace pro OpenAI Realtime (`REALTIME_*` v `.env.example`) zůstává jako
záložní plán; přepnutí by znamenalo nový modul vedle `app/voice.py`.

### Na co si dát pozor

**Všechny Gemini Live modely jsou preview** a IDs se mění rychle - model se
nastavuje explicitně přes `GEMINI_LIVE_MODEL`.

**Čeština funguje jen na Gemini API direct**, na Vertex / Agent Platform není
v seznamu jazyků. Nastavuje se přes `speech_config.language_code`.

**Sazby jsou pevné**: vstup 16 kHz, výstup 24 kHz, mono 16-bit PCM. Špatná
sazba na vstupu = model tě slyší zpomaleně a nerozumí.

**`mcp` knihovna mění API mezi major verzemi** (2.0 přejmenovalo
`streamablehttp_client`, `inputSchema`, `isError`); `app/mcp_tools.py` má
fallbacky na obě, ale `requirements.txt` drží podlahu `mcp>=2.0`.

## Home Assistant: tooly u nás, ne nativní MCP (iterace 3)

Nativní MCP by bylo méně kódu, ale vyžaduje vložit **HA long-lived token** do
session configu - ten pak leží na infrastruktuře poskytovatele modelu a volají ho
jeho servery. Bearer token ke všem exponovaným entitám, bez expirace.

Proto tooly vykonává náš backend přes `mcp_servers.json`. Model se dozví jen
názvy funkcí a argumenty, **token nikdy neopustí server** a whitelist funkcí je
pod kontrolou. KITT prostě nemá funkci "odemkni dveře" - zámky, dveře, jízda ani
nabíjení mu vědomě nejsou dostupné.

## Support

<div align="center">

[!["Buy Me A Coffee"](https://www.buymeacoffee.com/assets/img/custom_images/orange_img.png)](https://www.buymeacoffee.com/mirecekdg) [!["PayPal.me"](https://www.paypalobjects.com/en_US/i/btn/btn_donateCC_LG.gif)](https://www.paypal.com/donate/?business=LJ5ZF7Q9KMTRW&no_recurring=0&currency_code=USD)

</div>

## Licence

MIT - (c) 2026 Miroslav Dvorak

Tesla je registrovaná známka Tesla, Inc. Tento projekt s Tesla, Inc. nijak
nesouvisí. Logo ve vizualizéru je vlastní kresba z LED segmentů.