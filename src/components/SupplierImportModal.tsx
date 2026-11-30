import { useEffect, useRef, useState } from 'react';
import { useIms } from '../context/ImsContext';
import {
  blockingIssues, columnNames, defaults, draftPrice, draftRows, exportWorkbook, fillBarcodes,
  identify, readNumber, receivingItems, uppercaseFirst, workbookBytes, type Column, type ConversionConfig, type DraftLine, type PriceMatch,
  type Rule, type Source,
} from '../modules/supplierImport/conversion';
import { readDocument } from '../modules/supplierImport/documents';
import type { PurchaseItem } from '../utils/reconciliation';

const field = 'rounded border border-slate-300 bg-white px-2 py-1.5 text-sm';
const button = 'rounded border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-40';
const primary = 'rounded bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-40';
const editable = [
  ['name','斯语品名'], ['chinese','中文品类'], ['cost','单价2（源币种）'], ['discount','优惠价'],
  ['barcode','条码'], ['quantity','数量'], ['itemNo','货号'],
] as const;
const labels = { standard:'标准导出', delivery:'销售 / 送货单', combined:'中斯拼接', legacy:'斜杠混排', manual:'手动映射' };
const days = () => new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Bratislava', day:'2-digit', month:'2-digit', year:'numeric' })
  .format(new Date()).replace(/\//g,'.');
function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
function writeLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage may be disabled */ }
}
type DocumentDraft = { source: Source; rule: Rule; excluded?: boolean };

export function SupplierImportModal({ onClose, onCreate }: {
  onClose: () => void;
  onCreate: (items: PurchaseItem[], title: string) => Promise<boolean>;
}) {
  const { currentStore, apiCall } = useIms();
  const storeId = currentStore?.id;
  const prefix = 'supplier-import:' + storeId;
  const [config, setConfig] = useState<ConversionConfig>(() => ({ ...defaults, ...readLocal(prefix + ':config', defaults) }));
  const [documents, setDocuments] = useState<DocumentDraft[]>([]);
  const [selected, setSelected] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [supplierInput, setSupplier] = useState('');
  const [documentDate, setDocumentDate] = useState('');
  const [filename, setFilename] = useState('');
  const [currency, setCurrency] = useState('EUR');
  const [sourceLanguage, setSourceLanguage] = useState('');
  const [mixedCurrencies, setMixedCurrencies] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [rate, setRate] = useState('');
  const [fxSource, setFxSource] = useState('');
  const [fxDate, setFxDate] = useState('');
  const [loading, setLoading] = useState('');
  const [message, setMessage] = useState('');
  const [match, setMatch] = useState<Map<string, PriceMatch>>(new Map());
  const [compared, setCompared] = useState(false);
  const [remember, setRemember] = useState(true);
  const request = useRef<AbortController | undefined>(undefined);
  const manualRate = useRef(false);
  const currencyValue = useRef(currency);
  useEffect(() => () => request.current?.abort(), [storeId]);
  useEffect(() => {
    if (currency === 'EUR' || currency === '其他') return;
    const controller = new AbortController();
    apiCall<{date:string;rates:Record<string,number>}>('/api/supplier-import/rates', {signal:controller.signal}).then(data => {
      if (controller.signal.aborted || currencyValue.current !== currency || manualRate.current || !(data.rates[currency] > 0)) return;
      setRate(old => old || String(data.rates[currency]));
      setFxDate(old => old || data.date);
      setFxSource('ECB');
    }).catch(() => { /* The confirmation panel accepts a manual rate. */ });
    return () => controller.abort();
  }, [apiCall, currency]);
  const supplier = config.aliases[supplierInput.trim().toUpperCase()] || supplierInput.trim();
  const supplierKey = prefix + ':' + supplier.toLowerCase();
  const perEur = currency === 'EUR' ? 1 : readNumber(rate) ?? 0;
  const doc = documents[selected];
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line.barcode, (counts.get(line.barcode) ?? 0) + 1);
  const duplicates = new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key));
  const errors = lines.map((line) => blockingIssues(line, duplicates, perEur, config));
  const hasReturns = lines.some((line) => (readNumber(line.quantity) ?? 0) < 0);
  const requiresReview = documents.some(entry => !entry.excluded && entry.source.scanned);
  const canExport = lines.length > 0 && lines.length <= 2500 && !errors.some((row) => row.length)
    && !mixedCurrencies && (!requiresReview || reviewed) && perEur > 0 && Number.isFinite(config.multiplier) && config.multiplier > 0 && !loading;

  function markUncompared() {
    setCompared(false);
    setMatch(new Map());
  }

  async function upload(list: File[]) {
    if (list.length > 12 || list.reduce((sum, file) => sum + file.size, 0) > 72 * 1024 * 1024) {
      setMessage('一次最多上传 12 个文件，合计不超过 72 MB。');
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading('读取文件');
    setMessage('');
    setFiles(list);
    setSelected(0);
    setReviewed(false);
    setLines([]);
    markUncompared();
    const next: DocumentDraft[] = [];
    const failed: string[] = [];
    for (const file of list) {
      try {
        await readDocument(file, apiCall, controller.signal, setLoading, (source) => {
          const confirmed = supplier ? readLocal<Rule | null>(supplierKey + ':mapping', null) : null;
          const detected = identify(source) ?? confirmed;
          if (next.length>=40 || next.reduce((sum, entry)=>sum+entry.source.rows.length, source.rows.length)>5000) {
            throw new Error('单批最多读取 40 张表或页面、5000 行，请拆分后上传。');
          }
          next.push({ source, rule: detected ?? { format: 'manual', header: 0, columns: {} } });
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        failed.push(`${file.name}：${error instanceof Error ? error.message : '读取失败'}`);
        next.push({ source: {name: file.name, rows: [], scanned: true}, rule: {format:'manual',header:0,columns:{}} });
      }
    }
    if (!controller.signal.aborted) {
      setDocuments(next);
      const dateHints = [...new Set(list.flatMap(file => {
        const iso = file.name.match(/(?:^|[^0-9])(20\d{2})[-.]([01]\d)[-.]([0-3]\d)(?!\d)/);
        const european = file.name.match(/(?:^|[^0-9])([0-3]\d)\.([01]\d)\.(20\d{2})(?!\d)/);
        return iso ? [iso.slice(1).join('-')] : european ? [[european[3], european[2], european[1]].join('-')] : [];
      }))].filter(date => {
        const timestamp = Date.parse(date + 'T00:00:00Z');
        return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0,10) === date;
      });
      setDocumentDate(dateHints.length===1 ? dateHints[0] : '');
      const documentsText = next.flatMap(({source})=>source.rows).flat().join(' ');
      const detectedCurrencies = [
        ['EUR', /(?:\bEUR\b|€)/i], ['HUF', /(?:\bHUF\b|\d\s*FT\b)/i], ['CZK', /(?:\bCZK\b|\d\s*Kč)/i],
        ['PLN', /(?:\bPLN\b|\d\s*zł)/i], ['USD', /\bUSD\b/i],
      ] as const;
      const candidates = detectedCurrencies.filter(([, pattern]) => pattern.test(documentsText));
      setMixedCurrencies(candidates.length > 1);
      const detectedCurrency = candidates.length === 1 ? candidates[0][0] : candidates.length ? '其他' : 'EUR';
      if (detectedCurrency !== currency) {
        manualRate.current = false;
        currencyValue.current = detectedCurrency;
        setCurrency(detectedCurrency);
        setRate('');
        setFxDate('');
        setFxSource('');
      }
      setLoading('');
      if (candidates.length > 1) failed.push('检测到多个外币，请按币种分开上传，避免用同一个汇率换算。');
      setMessage(failed.join('\n') || (next.length ? '' : '文件没有可读取的表格。'));
    }
  }

  function changeDoc(change: (old: DocumentDraft) => DocumentDraft) {
    setDocuments((all) => all.map((entry, index) => index === selected ? change(entry) : entry));
    setLines([]);
    setReviewed(false);
    markUncompared();
  }

  function prepare() {
    const included = documents.filter(entry => !entry.excluded);
    if (!included.length || included.some(({source, rule}) => !source.rows.length || ['name','cost','quantity'].some(key => rule.columns[key as Column] === undefined))) {
      setMessage('请为每张表或页面指定品名、单价2和数量列，无法识别的页面可粘贴修正后的表格。');
      return;
    }
    const memories = readLocal<Record<string, { name: string; chinese: string }>>(supplierKey + ':names', {});
    const draft = included.flatMap(({source, rule}) => draftRows(source, rule, config)).map((line) => {
      const saved = memories[line.originalName];
      return saved ? { ...line, ...saved, needsTranslation: false } : line;
    });
    setReviewed(false);
    setLines(draft.length <= 2500 ? fillBarcodes(draft, config.prefix, readLocal<Record<string,string>>(supplierKey + ':barcodes', {})) : []);
    markUncompared();
    setMessage(draft.length > 2500 ? '单批最多转换 2500 个商品，请缩小范围重试。' : draft.length ? '请核对原文、条码、数量及单价2。扫描件尤其需要逐行确认。' : '未识别到商品行。');
  }

  async function compare() {
    const barcodes = [...new Set(lines.map((line) => line.barcode).filter((code) => /^\d{13}$/.test(code)))];
    if (!barcodes.length) return;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setLoading('查询当前门店售价');
    try {
      const prices = await apiCall<PriceMatch[]>('/api/supplier-import/prices', {
        method: 'POST', body: JSON.stringify({barcodes}), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setMatch(new Map(prices.map((price) => [price.barcode, price])));
      setCompared(true);
      setMessage('');
    } catch {
      if (!controller.signal.aborted) {
        markUncompared();
        setMessage('门店数据库暂不可用，本次未比对售价，可以继续导出。');
      }
    } finally {
      if (!controller.signal.aborted) setLoading('');
    }
  }

  async function loadRates() {
    setLoading('读取欧洲央行参考汇率');
    const requested = currency;
    manualRate.current = false;
    try {
      const data = await apiCall<{ date:string; rates:Record<string,number> }>('/api/supplier-import/rates');
      if (currencyValue.current !== requested || manualRate.current) return;
      if (!(data.rates[requested] > 0)) throw new Error('该币种未提供参考汇率。');
      manualRate.current = false;
      setRate(String(data.rates[currency]));
      setFxDate(data.date);
      setFxSource('ECB');
      setMessage('已使用欧洲央行 ' + data.date + ' 参考汇率。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法读取参考汇率，请手工输入。');
    } finally {
      setLoading('');
    }
  }

  async function translate() {
    if (!sourceLanguage) return;
    const memory = readLocal<Record<string, {name:string}>>(supplierKey + ':names', {});
    const candidates = [...new Set(lines.map((line) => line.originalName)
      .filter((name) => name && !memory[name]?.name))];
    if (!candidates.length) return;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setLoading('翻译品名');
    const translated = new Map<string,string>();
    try {
      for (let i=0;i<candidates.length;i+=30) {
        const names=candidates.slice(i,i+30);
        const results=await apiCall<string[]>('/api/supplier-import/translate',{
          method:'POST', body:JSON.stringify({language:sourceLanguage,names}), signal:controller.signal,
        });
        names.forEach((name,index)=>translated.set(name,results[index]));
      }
      if (!controller.signal.aborted) {
        setLines(all=>all.map(line=>{
          const candidate=translated.get(line.originalName);
          return candidate?{...line,name:uppercaseFirst(candidate.trim()),needsTranslation:true}:line;
        }));
        setReviewed(false);
        setMessage('请核对建议译名，确认后可保存到此浏览器的记忆库。');
      }
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : '翻译失败，已保留原品名。');
    } finally {
      if (!controller.signal.aborted) setLoading('');
    }
  }

  function saveMemory(output: string) {
    if (remember) {
      const names = readLocal<Record<string, { name: string; chinese: string }>>(supplierKey + ':names', {});
      const barcodes = readLocal<Record<string,string>>(supplierKey + ':barcodes', {});
      for (const line of lines) {
        if (line.originalName) names[line.originalName] = {name:line.name,chinese:line.chinese};
        if (line.itemNo && line.generated && supplier) barcodes[line.itemNo] = line.barcode;
      }
      if (documents.length===1 && documents[0].rule.format==='manual' && supplier) {
        writeLocal(supplierKey + ':mapping', documents[0].rule);
      }
      writeLocal(supplierKey + ':names', names);
      writeLocal(supplierKey + ':barcodes', barcodes);
    }
    const history = readLocal<unknown[]>(prefix + ':history', []);
    writeLocal(prefix + ':history', [{
      date: new Date().toISOString(), documentDate, supplier, output, sources: documents.filter(entry=>!entry.excluded).map(({source,rule}) => [source.name, rule.format]),
      rows: lines.length, currency, perEur, fxDate, fxSource:fxSource || (currency==='EUR'?'EUR':'manual'), compared,
    }, ...history].slice(0, 40));
  }

  function download(audit: boolean) {
    if (!canExport) return;
    const name = (filename.trim().replace(/\.xlsx$/i, '') || ((supplier || '货单') + days())) + (audit ? '-比价' : '');
    const sanitized = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
    const used = new Set(readLocal<string[]>(prefix + ':filenames', []));
    let output = sanitized + '.xlsx';
    for (let n = 1; used.has(output); n++) output = `${sanitized}-${n}.xlsx`;
    let url: string;
    try {
      const bytes = workbookBytes(exportWorkbook(lines, supplier, config, perEur, match, audit), audit, lines.length);
      url = URL.createObjectURL(new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导出失败');
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = output;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    used.add(output);
    writeLocal(prefix + ':filenames', [...used].slice(-200));
    saveMemory(output);
    setMessage('已生成 ' + output);
  }

  async function createOrder() {
    if (!canExport || !supplier || hasReturns) return;
    setLoading('保存验货单');
    try {
      const title = (filename.trim() || supplier + days()).replace(/\.xlsx$/i,'');
      if (await onCreate(receivingItems(lines, supplier, perEur, config), title)) {
        saveMemory(title);
        onClose();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '生成验货单失败');
    } finally {
      setLoading('');
    }
  }

  function edit(id: string, key: typeof editable[number][0], value: string) {
    setLines((all) => all.map((line) => line.id === id ? { ...line, [key]: value, ...(key === 'name' ? { needsTranslation:false } : {}) } : line));
    if (key === 'barcode') markUncompared();
  }

  return <section role="dialog" aria-modal="true" aria-labelledby="supplier-heading"
    className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/60 p-3">
    <div className="flex max-h-[94vh] w-full max-w-7xl flex-col rounded-xl bg-white shadow-xl">
      <header className="flex items-center justify-between border-b px-4 py-3">
        <div><h2 id="supplier-heading" className="text-lg font-bold">供应商货单转换</h2>
          <div className="text-xs text-slate-600">{currentStore?.storeName}</div></div>
        <button className={button} onClick={onClose}>关闭</button>
      </header>
      <div className="space-y-4 overflow-auto p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className={button}>上传 Excel、PDF 或照片
            <input className="sr-only" type="file" multiple accept=".xls,.xlsx,.pdf,.png,.jpg,.jpeg,.webp"
              disabled={!!loading} onChange={(e) => { if (e.currentTarget.files?.length) void upload(Array.from(e.currentTarget.files)); }} />
          </label>
          <span className="text-sm text-slate-600">{files.length ? `${files.length} 个文件` : '还未选择文件'}</span>
          {loading && <span role="status" className="text-sm text-indigo-700">{loading}…</span>}
        </div>
        {message && <div role="status" className="whitespace-pre-line rounded border bg-slate-50 p-3 text-sm">{message}</div>}
        <div className="flex flex-wrap gap-3">
          <label className="grid gap-1 text-sm">供应商 <input className={field} list="supplier-history" value={supplierInput} onChange={(e) => setSupplier(e.target.value)} /></label>
          <datalist id="supplier-history">{[...new Set(readLocal<{supplier?:string}[]>(prefix+':history',[]).map(x=>x.supplier).filter(Boolean))].map(s => <option key={s} value={s} />)}</datalist>
          <label className="grid gap-1 text-sm">币种 <select className={field} value={currency} onChange={(e) => {manualRate.current=false;currencyValue.current=e.target.value;setCurrency(e.target.value);setRate('');setFxDate('');setFxSource('');}}>
            <option>EUR</option><option>HUF</option><option>CZK</option><option>PLN</option><option>USD</option><option>其他</option>
          </select></label>
          {currency !== 'EUR' && <>
            <label className="grid gap-1 text-sm">1 EUR 对应源币数量 <input className={field} inputMode="decimal" value={rate} onChange={(e) => {manualRate.current=true;setRate(e.target.value);setFxSource('');}} /></label>
            <label className="grid gap-1 text-sm">汇率日期 <input className={field} type="date" value={fxDate} onChange={(e) => {setFxDate(e.target.value);setFxSource('');}} /></label>
            <button className={button+' self-end'} disabled={!!loading||currency==='其他'} onClick={()=>void loadRates()}>取欧洲央行汇率</button>
          </>}
          <label className="grid gap-1 text-sm">单据日期（选填） <input className={field} type="date" value={documentDate} onChange={e=>setDocumentDate(e.target.value)} /></label>
          <label className="grid gap-1 text-sm">文件名 <input className={field} placeholder={(supplier || '货单') + days()} value={filename} onChange={(e) => setFilename(e.target.value)} /></label>
        </div>
        <details className="rounded border p-3 text-sm">
          <summary className="cursor-pointer font-medium">算价与品类设置</summary>
          <div className="mt-2 flex flex-wrap gap-3">
            <label>系数 <input className={field+' w-20'} type="number" step="any" min="0.01" value={config.multiplier}
              onChange={e=>setConfig({...config,multiplier:+e.target.value})}/></label>
            <label>向上取整小数位 <input className={field+' w-16'} type="number" min="0" max="4" value={config.rounding}
              onChange={e=>setConfig({...config,rounding:Math.max(0,Math.min(4,Math.trunc(+e.target.value)))})}/></label>
            <label>条码前缀 <input className={field+' w-20'} value={config.prefix} maxLength={8}
              onChange={e=>setConfig({...config,prefix:e.target.value.replace(/\D/g,'')})}/></label>
            <label>品类词库 <input className={field} value={config.categories.join('，')}
              onChange={e=>setConfig({...config,categories:e.target.value.split(/[，,]/)})}/></label>
            <button className={button} onClick={()=>{writeLocal(prefix+':config',config);setMessage('设置已保存到此浏览器。');}}>保存设置</button>
          </div>
        </details>
        {doc && <div className="space-y-2 rounded border p-3 text-sm">
          <div className="flex flex-wrap gap-3">
            <select aria-label="源文件或页面" className={field} value={selected} onChange={(e)=>setSelected(+e.target.value)}>
              {documents.map(({source,rule},i)=><option key={i} value={i}>{source.name} · {labels[rule.format]}{documents[i].excluded?' · 已排除':''}</option>)}
            </select>
            <span className="self-center text-xs text-slate-600">共 {documents.length} 张表或页面{doc.source.scanned ? ' · OCR / 人工核对' : ''}</span>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!doc.excluded}
            onChange={e=>changeDoc(entry=>({...entry,excluded:e.target.checked}))}/> 不导入此表或页面</label>
          <div className="overflow-x-auto"><table className="text-xs"><tbody>
            {doc.source.rows.slice(Math.max(doc.rule.header,0), Math.max(doc.rule.header,0)+4).map((row,i)=><tr key={i}>{row.map((cell,j)=>
              <td key={j} className="min-w-20 max-w-48 truncate border px-2 py-1">{cell}</td>)}</tr>)}
          </tbody></table></div>
          <div className="flex flex-wrap gap-2">
            <label>表头行 <input className={field+' w-16'} type="number" min="0" max={doc.source.rows.length}
              value={doc.rule.header+1} onChange={(e)=>changeDoc((x)=>({...x,rule:{...x.rule,header:Math.max(0,Math.trunc(+e.target.value))-1}}))}/></label>
            {(Object.entries(columnNames) as [Column,string][]).map(([key,label])=>
              <label key={key}>{label} <select className={field+' max-w-36'} value={doc.rule.columns[key] ?? ''} onChange={(e)=>{
                const value=e.target.value;
                changeDoc((x)=>({...x,rule:{...x.rule,columns:{...x.rule.columns,[key]:value===''?undefined:+value}}}));
              }}><option value="">选择列</option>{Array.from({length:Math.max(0,...doc.source.rows.slice(0,30).map(r=>r.length))},(_,i)=>
                <option key={i} value={i}>{i+1} {doc.source.rows[doc.rule.header]?.[i] || ''}</option>)}</select></label>)}
          </div>
          <details><summary className="cursor-pointer">手工修正识别表格（制表符分列）</summary>
            <textarea key={selected} className={field+' mt-2 h-40 w-full font-mono'} value={doc.source.rows.map(r=>r.join('\t')).join('\n')}
              onChange={(e)=>{const value=e.target.value;changeDoc(x=>({...x,source:{...x.source,rows:value.split(/\r?\n/).map(r=>r.split('\t'))}}));}}/>
          </details>
          <div className="flex flex-wrap gap-2">
            {files.filter(f=>/\.(pdf|png|jpe?g|webp)$/i.test(f.name)).map((file,i)=><button key={i} className={button} onClick={()=>{
              const url=URL.createObjectURL(file);
              window.open(url,'_blank','noopener');
              setTimeout(()=>URL.revokeObjectURL(url),120000);
            }}>查看原件：{file.name}</button>)}
          </div>
          <button className={primary} disabled={!!loading} onClick={prepare}>生成预览</button>
        </div>}
        {!!lines.length && <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <b>{lines.length} 行 · {errors.filter(r=>r.length).length} 行待修正 · {lines.filter(r=>(readNumber(r.quantity)??0)<0).length} 行退货</b>
            <button className={button} disabled={!!loading || lines.length>2500} onClick={() => void compare()}>与本店售价比对</button>
            <select className={field} aria-label="翻译源语言" value={sourceLanguage} onChange={e=>setSourceLanguage(e.target.value)}>
              <option value="">选择待翻译语言</option><option value="hu">匈牙利语</option><option value="cs">捷克语</option>
              <option value="en">英语</option><option value="zh">中文</option>
            </select>
            <button className={button} disabled={!!loading||!sourceLanguage} onClick={()=>void translate()}>本地翻译成斯语</button>
            {!compared && <span className="text-amber-800">本次未比对售价</span>}
          </div>
          <div className="overflow-x-auto rounded border"><table className="w-full text-xs">
            <thead className="bg-slate-100"><tr>{['原文 / 来源',...editable.map(x=>x[1]),'新售价','本店现价','校验'].map(x=><th className="px-2 py-2 text-left" key={x}>{x}</th>)}</tr></thead>
            <tbody>{lines.map((line,i) => {
              const old=match.get(line.barcode), price=draftPrice(line,perEur,config);
              const canReuse=old?.name && !/\p{Script=Han}/u.test(old.name);
              return <tr key={line.id} className={errors[i].length?'bg-rose-50':!line.chinese||line.needsTranslation||readNumber(line.quantity)===0?'bg-amber-50':'bg-white'}>
                <td className="min-w-32 border p-1">{line.originalName}<div className="text-slate-500">{line.source}</div>
                  {canReuse && <button className="underline" onClick={()=>edit(line.id,'name',old.name!)}>使用门店原名</button>}</td>
                {editable.map(([key,label])=><td key={key} className="border p-1"><input aria-label={`${label} 第 ${i+1} 行`} className="w-24 rounded border px-1 py-1" value={line[key]} onChange={(e)=>edit(line.id,key,e.target.value)}/></td>)}
                <td className="border p-1">{price.retail?.toFixed(2) ?? '—'}</td>
                <td className={'min-w-16 border p-1 '+(old?.price!=null&&price.retail!=null&&price.retail<old.price?'text-emerald-700':'')}>
                  {old?.ambiguous?'价格冲突':old?.price!=null?old.price.toFixed(2):compared?'未匹配':'—'}</td>
                <td className="min-w-24 border p-1">{errors[i].join('、')||(line.needsTranslation?'译名待确认':!line.chinese?'品类待确认':readNumber(line.quantity)===0?'数量为零':'')}</td>
              </tr>;
            })}</tbody>
          </table></div>
        </div>}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
        <label className="mr-auto text-sm"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> 记住本次修正的品名、品类和补码</label>
        {requiresReview && <label className="text-xs text-amber-800"><input type="checkbox" checked={reviewed}
          onChange={e=>setReviewed(e.target.checked)}/> 已对照原图核对条码、数量和价格</label>}
        {hasReturns && <span className="text-xs text-amber-800">退货负数可导出，需单独处理后再生成验货单。</span>}
        <button className={button} disabled={!canExport} onClick={()=>download(true)}>下载 11 列比价表</button>
        <button className={button} disabled={!canExport} onClick={()=>download(false)}>下载 10 列导入表</button>
        <button className={primary} disabled={!canExport||!supplier||hasReturns} onClick={()=>void createOrder()}>生成验货单</button>
      </footer>
    </div>
  </section>;
}
