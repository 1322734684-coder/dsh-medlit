# dsh-medlit

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that gives the agent medical literature retrieval tools. It registers two model-facing tools:

| Tool | Purpose |
| --- | --- |
| `medical_literature_search` | Search literature by database + query. **PubMed** is retrieved natively via NCBI E-utilities (structured JSON: PMID, authors, journal, year, DOI, abstract). **CNKI / Wanfang / Ovid / Cochrane / Embase / Web of Science / Scopus / SinoMed** have no public API, so it returns a deep link plus a site-restricted web search of real hits. |
| `pubmed_fetch` | Fetch a full record and abstract for one or more PMIDs. |

## How it works

- **PubMed** uses NCBI E-utilities (`esearch` → `esummary` → optionally `efetch` for abstracts). The HTTP call is made with Node's global `fetch` inside the Harness host process, so it needs real HTTPS egress to `eutils.ncbi.nlm.nih.gov`. If the call fails (e.g. the network SNI-blocks NCBI), it automatically falls back to the agent's web-search provider, which still returns real PubMed literature links.
- **Subscription databases** (CNKI, Wanfang, Ovid, Embase, WoS, Scopus, SinoMed, Cochrane) intentionally do **not** go through any API — they expose no public API. The tool returns a browser-ready search deep link and a `web.search` restricted to that site's domain.

## Install

The plugin is a profile *bundle*. Mount it into a dsh profile (for example `web`):

```sh
# from the plugin checkout
dsh plugin --profile web add file:./dsh-medlit
```

or add it to your profile's `dsh.profile.bundles` list. On next start the `medlit` row mounts and the two tools become available.

## Configuration

Configure via the profile patch layer (or the row's `config`). **Never commit these values.**

```yaml
- insert:
    - id: medlit
      name: dsh-medlit
      config:
        # NCBI E-utilities API key (optional; raises the rate limit to ~10 req/s).
        # Get one free at https://www.ncbi.nlm.nih.gov/account/settings/
        apiKey: <your-ncbi-api-key>
        # Local HTTP(S) proxy (e.g. Clash / v2ray). Only needed when direct
        # HTTPS egress to eutils.ncbi.nlm.nih.gov is SNI-blocked (common behind
        # some campus/country networks). Use your own proxy address here.
        proxy: http://<proxy-host>:<port>
```

`proxy` is applied **per request** (using `node:https` + `https-proxy-agent`) so it does not disturb the rest of the Harness process. If `proxy` is omitted/empty, the plugin uses Node's global `fetch` directly.

## Usage examples

```
medical_literature_search(database="pubmed", query="insulin resistance AND brain age gap", maxResults=10, includeAbstracts=true)
medical_literature_search(database="cnki", query="心力衰竭 药物治疗")
pubmed_fetch(pmids=["42445959","41181882"])
```

PubMed `query` accepts field syntax, e.g. `insulin resistance[Title/Abstract] AND 2019:2026[dp]`.

## Security notes (please read)

- **No secrets in this repo.** The plugin reads `apiKey` / `proxy` from the row `config`; there are **no hardcoded credentials** in the source. Your NCBI key and proxy address live only in your **profile config** (`<profile>/cordis.patch.yml`), which you must **never commit or publish**.
- **Error redaction.** Any URL that fails an HTTP request is redacted (`api_key=<redacted>`) in tool output and host logs, so the key does not leak through an error message.
- **Never publish your `~/.dsh` directory** or any file containing `.credentials.yaml`, session data, settings, or your NCBI key / institutional credentials.
- Rotate your NCBI API key if it was ever exposed or shared.

## Contributing / License

MIT. Contributions welcome.
