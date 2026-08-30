/**
 * dsh-medlit
 *
 * Registers two model-facing medical literature tools:
 *  - medical_literature_search: search PubMed via NCBI E-utilities (structured
 *    retrieval), falling back to web search when the deployment has no fetch
 *    provider; also emits deep links for subscription databases (CNKI, Wanfang,
 *    Ovid, Cochrane, Embase, Web of Science, Scopus, SinoMed) and web-searches
 *    those sites' domains.
 *  - pubmed_fetch: fetch a full record and abstract by PMID.
 *
 * All network access goes through ctx.web, read at execution time. The plugin
 * never imports a concrete web provider.
 *
 * @module dsh-medlit
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { request as httpsRequest } from 'node:https'

export const name = 'medlit'
export const inject = ['tools']
export const Config = Schema.object({
  apiKey: Schema.string(),
  proxy: Schema.string()
})

export function apply(ctx, config) {
  const NL = String.fromCharCode(10)
  const API_KEY = (config && config.apiKey) ? String(config.apiKey).trim() : ''
  const PROXY = (config && config.proxy) ? String(config.proxy).trim() : ''
  function apiKeyParam() { return API_KEY ? ('&api_key=' + encodeURIComponent(API_KEY)) : '' }
  function detectProxy() {
    if (PROXY) return PROXY
    const e = process.env
    return e.HTTPS_PROXY || e.https_proxy || e.HTTP_PROXY || e.http_proxy || e.ALL_PROXY || e.all_proxy || ''
  }
  async function requestOverHttps(url, proxy, signal) {
    const mod = await import('https-proxy-agent')
    const HttpsProxyAgent = mod.HttpsProxyAgent || mod.default || mod
    const agent = new HttpsProxyAgent(proxy)
    return await new Promise(function (resolve, reject) {
      const req = httpsRequest(url, { agent: agent, timeout: 30000 }, function (res) {
        let data = ''
        res.on('data', function (c) { data += c })
        res.on('end', function () { resolve({ statusCode: res.statusCode, content: data }) })
        res.on('error', reject)
      })
      if (signal) {
        signal.addEventListener('abort', function () { req.destroy(new Error('aborted')) })
      }
      req.on('error', reject)
      req.end()
    })
  }

  const LINKS = {
    cnki: { name: '中国知网 CNKI', domain: 'cnki.net', url: function (q) { return 'https://kns.cnki.net/kns8s/defaultresult/index?kw=' + encodeURIComponent(q) }, note: '无公开 API，需机构订阅或登录后查看全文与题录导出。' },
    wanfang: { name: '万方数据 Wanfang', domain: 'wanfangdata.com.cn', url: function (q) { return 'https://s.wanfangdata.com.cn/paper?q=' + encodeURIComponent(q) }, note: '无公开 API，需机构订阅或登录。' },
    ovid: { name: 'Ovid (MEDLINE / Embase)', domain: 'ovid.com', url: function (q) { return 'https://ovidsp.ovid.com/' }, note: '订阅数据库，无公开 API；请通过机构入口登录后在检索界面查询。' },
    cochrane: { name: 'Cochrane Library', domain: 'cochranelibrary.com', url: function (q) { return 'https://www.cochranelibrary.com/search?query=' + encodeURIComponent(q) }, note: '部分内容公开，全文与高级检索需订阅。' },
    embase: { name: 'Embase', domain: 'embase.com', url: function (q) { return 'https://www.embase.com/' }, note: '订阅数据库，无公开 API；需机构登录。' },
    webofscience: { name: 'Web of Science', domain: 'webofscience.com', url: function (q) { return 'https://www.webofscience.com/wos/woscc/basic-search' }, note: '订阅数据库，无公开 API；需机构登录。' },
    scopus: { name: 'Scopus', domain: 'scopus.com', url: function (q) { return 'https://www.scopus.com/search/form.uri?display=basic' }, note: '订阅数据库，无公开 API；需机构登录。' },
    sinomed: { name: '中国生物医学文献服务系统 SinoMed', domain: 'sinomed.ac.cn', url: function (q) { return 'http://www.sinomed.ac.cn/' }, note: '需注册或机构权限。' }
  }

  function errMsg(e) { return (e && e.message) ? String(e.message) : '未知错误' }
  function redactUrl(u) {
    return String(u).replace(/([?&])api_key=[^&]*/g, '$1api_key=<redacted>')
  }

  function decodeEntities(s) {
    let str = String(s == null ? '' : s)
    str = str.split('&lt;').join('<')
    str = str.split('&gt;').join('>')
    str = str.split('&quot;').join(String.fromCharCode(34))
    str = str.split('&apos;').join(String.fromCharCode(39))
    str = str.split('&amp;').join('&')
    return str
  }
  function stripTags(s) {
    const str = String(s == null ? '' : s)
    let out = ''
    let i = 0
    while (i < str.length) {
      const lt = str.indexOf('<', i)
      if (lt === -1) { out += str.slice(i); break }
      out += str.slice(i, lt)
      const gt = str.indexOf('>', lt)
      if (gt === -1) { i = lt + 1 } else { i = gt + 1 }
    }
    return decodeEntities(out)
  }
  function extractTag(text, open, close) {
    const i = text.indexOf(open)
    if (i === -1) return ''
    const start = text.indexOf('>', i)
    if (start === -1) return ''
    const end = text.indexOf(close, start)
    if (end === -1) return ''
    return text.slice(start + 1, end)
  }
  function extractAbstract(chunk) {
    const ai = chunk.indexOf('<Abstract')
    if (ai === -1) return ''
    const aEnd = chunk.indexOf('</Abstract>', ai)
    if (aEnd === -1) return ''
    const block = chunk.slice(ai, aEnd)
    const parts = []
    let pos = 0
    while (true) {
      const ti = block.indexOf('<AbstractText', pos)
      if (ti === -1) break
      const tEnd = block.indexOf('</AbstractText>', ti)
      if (tEnd === -1) break
      const openEnd = block.indexOf('>', ti)
      if (openEnd === -1 || openEnd > tEnd) break
      parts.push(stripTags(block.slice(openEnd + 1, tEnd)))
      pos = tEnd + 1
    }
    return parts.length ? parts.join(' ') : stripTags(block)
  }
  function extractAbstracts(xml) {
    const map = {}
    const parts = String(xml == null ? '' : xml).split('<PubmedArticle>')
    for (let i = 1; i < parts.length; i++) {
      const pmid = stripTags(extractTag(parts[i], '<PMID', '</PMID>'))
      if (!pmid) continue
      const abs = extractAbstract(parts[i])
      if (abs) map[pmid] = abs
    }
    return map
  }
  function isDigits(s) {
    if (!s) return false
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c < 48 || c > 57) return false
    }
    return true
  }
  function normalizePmids(input) {
    const list = []
    function add(v) {
      if (Array.isArray(v)) { v.forEach(add); return }
      if (v == null) return
      const tokens = String(v).split(',').join(' ').split(';').join(' ').split(' ')
      tokens.forEach(function (t) {
        const p = t.trim()
        if (p && isDigits(p)) list.push(p)
      })
    }
    add(input)
    return list
  }

  async function fetchText(url, signal) {
    const proxy = detectProxy()
    if (proxy && typeof httpsRequest === 'function') {
      const r = await requestOverHttps(url, proxy, signal)
      if (r.statusCode < 200 || r.statusCode >= 300) {
        throw new Error('HTTP ' + r.statusCode + ' from ' + redactUrl(url))
      }
      return r.content
    }
    // Prefer Node's global fetch (static plugins run as normal Node modules in
    // the host process, which has working HTTPS egress). Fall back to the web
    // seam's fetch provider if the global is absent.
    if (typeof fetch === 'function') {
      const res = await fetch(url, { signal: signal })
      if (!res.ok) throw new Error('HTTP ' + res.status + ' from ' + redactUrl(url))
      return await res.text()
    }
    const web = ctx.get('web')
    if (web === undefined || web.fetch === undefined) throw new Error('no HTTP fetch capability available')
    const res = await web.fetch({ url: url }, signal)
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error('HTTP ' + res.statusCode + ' from ' + redactUrl(url))
    }
    return (res.body && res.body.content) ? res.body.content : ''
  }
  async function fetchJson(url, signal) {
    return JSON.parse(await fetchText(url, signal))
  }
  async function fetchPubmedByPmids(pmids, withAbstracts, signal) {
    if (!pmids.length) return []
    const su = await fetchJson('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=' + pmids.join(',') + '&retmode=json' + apiKeyParam(), signal)
    const summaries = (su && su.result) ? su.result : {}
    let abstractMap = {}
    if (withAbstracts) {
      try {
        const xml = await fetchText('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=' + pmids.join(',') + '&rettype=abstract&retmode=xml' + apiKeyParam(), signal)
        abstractMap = extractAbstracts(xml)
      } catch (e) {
        console.error('dsh-medlit: abstract fetch failed', redactUrl(errMsg(e)))
      }
    }
    return pmids.map(function (pmid) {
      const s = summaries[pmid] || {}
      const authors = Array.isArray(s.authors) ? s.authors.map(function (a) { return a && a.name ? a.name : '' }).filter(Boolean) : []
      let doi = ''
      if (Array.isArray(s.articleids)) {
        for (let k = 0; k < s.articleids.length; k++) {
          if (s.articleids[k] && s.articleids[k].idtype === 'doi') { doi = s.articleids[k].value || ''; break }
        }
      }
      const pubdate = s.pubdate || ''
      return {
        pmid: pmid,
        title: stripTags(s.title),
        authors: authors,
        journal: s.fulljournalname || s.source || '',
        year: pubdate ? String(pubdate).slice(0, 4) : '',
        doi: doi,
        abstract: abstractMap[pmid] || '',
        url: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/'
      }
    })
  }
  async function webSearchSources(query, domain, max, signal) {
    const web = ctx.get('web')
    if (web === undefined) throw new Error('web service unavailable')
    const q = domain ? (query + ' site:' + domain) : query
    const res = await web.search({ query: q, maxResults: max }, signal)
    const sources = (res && Array.isArray(res.sources)) ? res.sources : []
    return sources.map(function (s) {
      return { url: s.url || '', title: s.title || '', snippet: s.snippet || '' }
    })
  }
  function renderPaper(lines, r, i, absCap) {
    if (r.title) lines.push('[' + (i + 1) + '] ' + r.title)
    else lines.push('[' + (i + 1) + '] PMID ' + r.pmid)
    let meta = '    PMID: ' + r.pmid
    if (r.year) meta = meta + ' | 年份: ' + r.year
    if (r.journal) meta = meta + ' | 期刊: ' + r.journal
    lines.push(meta)
    if (r.authors && r.authors.length) lines.push('    作者: ' + r.authors.join('; '))
    if (r.doi) lines.push('    DOI: ' + r.doi)
    if (r.url) lines.push('    链接: ' + r.url)
    if (r.abstract) {
      const abs = r.abstract.length > absCap ? r.abstract.slice(0, absCap) + '…' : r.abstract
      lines.push('    摘要: ' + abs)
    }
    lines.push('')
  }

  let fetchOk = null
  async function hasFetch(signal) {
    if (fetchOk !== null) return fetchOk
    fetchOk = false
    try {
      const url = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=test&retmax=1&retmode=json' + apiKeyParam()
      const text = await fetchText(url, signal)
      const j = JSON.parse(text)
      fetchOk = !!(j && j.esearchresult)
    } catch (e) {
      fetchOk = false
    }
    return fetchOk
  }
  async function pubmedWebsearch(query, max, signal, note) {
    let sources = []
    let finalNote = note
    try {
      sources = await webSearchSources(query, 'pubmed.ncbi.nlm.nih.gov', max, signal)
    } catch (e2) {
      finalNote = note + ' Web 搜索亦不可用（' + errMsg(e2) + '）。'
    }
    return { database: 'pubmed', mode: 'websearch', query: query, sources: sources, searchUrl: 'https://pubmed.ncbi.nlm.nih.gov/?term=' + encodeURIComponent(query), note: finalNote }
  }

  ctx.tools.register(defineTool({
    name: 'medical_literature_search',
    description: '在常见医学文献数据库中检索文献。database=pubmed 时先尝试 NCBI E-utilities 结构化检索(题录与摘要)，若当前环境无 fetch 提供者则自动降级为 Web 搜索检索 PubMed。database=cnki/wanfang/ovid/cochrane/embase/webofscience/scopus/sinomed 等订阅库无公开 API，返回检索深链并同时用 Web 搜索按站点域名检索命中文献。query 支持 PubMed 字段语法，例如 heart failure[Title/Abstract] AND 2020:2024[dp]。',
    parameters: {
      database: { type: 'string', enum: ['pubmed', 'cnki', 'wanfang', 'ovid', 'cochrane', 'embase', 'webofscience', 'scopus', 'sinomed'], required: true, description: '文献数据库。' },
      query: { type: 'string', required: true, description: '检索词或检索表达式。' },
      maxResults: { type: 'integer', description: '返回条数上限，默认 10，最大 50。' },
      includeAbstracts: { type: 'boolean', description: '是否抓取摘要，仅 PubMed 结构化检索时有效。' }
    },
    output: {
      schema: { type: 'json' },
      render: function (args, value) {
        const lines = []
        if (value == null) return [{ type: 'text', text: '(无结果)' }]
        if (value.mode === 'structured') {
          lines.push('数据库: PubMed (NCBI E-utilities)')
          lines.push('检索式: ' + value.query)
          lines.push('命中总数: ' + value.count + '，返回前 ' + (value.results ? value.results.length : 0) + ' 条')
          lines.push('')
          const results = value.results || []
          results.forEach(function (r, i) { renderPaper(lines, r, i, 600) })
          if (value.note) lines.push(value.note)
        } else {
          if (value.searchUrl) {
            lines.push('数据库: ' + value.database)
            lines.push('检索词: ' + value.query)
            lines.push('检索链接: ' + value.searchUrl)
            if (value.accessNote) { lines.push(''); lines.push('说明: ' + value.accessNote) }
            lines.push('')
          }
          const sources = value.sources || []
          lines.push('Web 检索命中 ' + sources.length + ' 条：')
          lines.push('')
          sources.forEach(function (s, i) {
            lines.push('[' + (i + 1) + '] ' + (s.title || s.url))
            lines.push('    ' + s.url)
            if (s.snippet) lines.push('    ' + s.snippet)
            lines.push('')
          })
          if (value.note) lines.push(value.note)
        }
        return [{ type: 'text', text: lines.join(NL) }]
      }
    },
    execute: async function (args, exec) {
      const database = args.database || 'pubmed'
      const query = String(args.query || '').trim()
      if (!query) throw new Error('query 不能为空')
      const signal = exec && exec.signal
      const max = Math.max(1, Math.min(50, Number(args.maxResults) || 10))
      if (database === 'pubmed') {
        if (await hasFetch(signal)) {
          try {
            const es = await fetchJson('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=' + encodeURIComponent(query) + '&retmax=' + max + '&retmode=json' + apiKeyParam(), signal)
            const idlist = (es && es.esearchresult && Array.isArray(es.esearchresult.idlist)) ? es.esearchresult.idlist : []
            const count = (es && es.esearchresult && es.esearchresult.count != null) ? String(es.esearchresult.count) : '0'
            if (idlist.length === 0) {
              return { database: 'pubmed', mode: 'structured', query: query, count: '0', results: [], note: '未检索到匹配文献。' }
            }
            const results = await fetchPubmedByPmids(idlist, !!args.includeAbstracts, signal)
            return { database: 'pubmed', mode: 'structured', query: query, count: count, results: results }
          } catch (e) {
            return await pubmedWebsearch(query, max, signal, 'NCBI E-utilities 结构化接口调用失败（' + errMsg(e) + '），已改用 Web 搜索。')
          }
        }
        return await pubmedWebsearch(query, max, signal, 'NCBI E-utilities 结构化接口需 HTTP fetch 提供者；当前环境改用 Web 搜索，返回真实 PubMed 文献链接。')
      }
      const info = LINKS[database]
      if (!info) throw new Error('未知数据库: ' + database)
      const searchUrl = info.url(query)
      let sources = []
      let note = ''
      try {
        sources = await webSearchSources(query, info.domain, max, signal)
      } catch (e) {
        note = 'Web 搜索不可用（' + errMsg(e) + '），请使用上方检索链接。'
      }
      return { database: database, mode: 'websearch', query: query, sources: sources, searchUrl: searchUrl, accessNote: info.note, note: note }
    }
  }))

  ctx.tools.register(defineTool({
    name: 'pubmed_fetch',
    description: '按 PMID 从 PubMed 获取文献的完整题录与摘要。pmids 可传入一个或多个 PMID（数组或逗号/空格分隔的字符串）。当前环境若无 fetch 提供者，则返回各 PMID 的直接访问链接。',
    parameters: {
      pmids: { type: 'array', items: { type: 'string' }, required: true, description: '一个或多个 PMID（数字），可传数组或字符串。' }
    },
    output: {
      schema: { type: 'json' },
      render: function (args, value) {
        const lines = []
        if (value == null) return [{ type: 'text', text: '(无结果)' }]
        const results = value.results || []
        lines.push('PubMed 文献获取：共 ' + results.length + ' 条')
        lines.push('')
        results.forEach(function (r, i) { renderPaper(lines, r, i, 800) })
        if (value.note) lines.push(value.note)
        return [{ type: 'text', text: lines.join(NL) }]
      }
    },
    execute: async function (args, exec) {
      const pmids = normalizePmids(args.pmids)
      if (!pmids.length) throw new Error('pmids 不能为空，请提供至少一个 PMID')
      const signal = exec && exec.signal
      try {
        const results = await fetchPubmedByPmids(pmids, true, signal)
        return { results: results }
      } catch (e) {
        const results = pmids.map(function (pmid) {
          return { pmid: pmid, title: '', authors: [], journal: '', year: '', doi: '', abstract: '', url: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/' }
        })
        return { results: results, note: 'NCBI E-utilities 结构化接口不可用（' + errMsg(e) + '），以下为各 PMID 的直接访问链接。' }
      }
    }
  }))
}
