"use strict";

(() => {
  const {move, change, compare, pack} = window.TigerAtlasMath;
  const finite = Number.isFinite;
  const val = n => finite(n) ? n.toFixed(2) : "—";
  const usd = n => finite(n) ? "$" + val(n) : "—";
  const pct = n => finite(n) ? (n > 0 ? "+" : "") + val(n) + "%" : "待补";
  const tone = n => !finite(n) || n === 0 ? "flat" : n > 0 ? "up" : "down";
  const short = day => day ? day.slice(5, 10).replace("-", "/") : "待核";
  const cn = stamp => stamp ? new Date(Date.parse(stamp) + 28800000).toISOString().slice(0,16).replace("T"," ") : "待核";
  const opinion = stock => stock?.action === "buy" ? "纸面计划" : stock?.action === "watch" ? "仅观察" : "无模型动作";
  const groupName = s => s.replace(/产业链$/u, "");
  const lookup = (period, code) => period?.stocks.find(stock => stock.code === code);
  const original = run => "/api/public/decision-report?runId=" + encodeURIComponent(run);
  const shortAction = o => o ? opinion(o) : "未入选";
  const styles = ["#61d7ff", "#ffc971", "#c9a7ff", "#5be5af", "#ff8190", "#b8db68"];
  const modes = {bubbles:"气泡", group:"按赛道", direction:"涨跌", action:"状态", list:"列表"};
  const pages = {map:"研究地图", scan:"扫描全景", chains:"产业链", compare:"多股对比", review:"两期复盘", history:"时间轴"};
  const status = {true:"通过", false:"未通过", null:"未评估"};
  const tri = v => status[v] || "待核验";
  function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children.filter(v => v != null));
    return node;
  }
  const box = (cls, ...children) => el("div", cls, ...children);
  const hint = text => el("p", "ta-note", text);
  const strong = text => el("strong", "", text);
  const tag = (text, cls = "") => el("span", "ta-tag " + cls, text);
  const button = (text, handler, selected, cls = "") => {
    const b = el("button", cls, text);
    b.type = "button";
    if (selected != null) b.setAttribute("aria-pressed", String(selected));
    b.addEventListener("click", handler);
    return b;
  };
  function pick(label, options, value, act) {
    const node = el("select");
    node.setAttribute("aria-label", label);
    for (const [key, title] of options) node.add(new Option(title, key));
    node.value = String(value);
    node.addEventListener("change", () => act(node.value));
    return node;
  }
  function buttons(labels, active, act, label) {
    const bar = box("ta-buttons", ...Object.entries(labels).map(([key, title]) => button(title, () => act(key), key === String(active))));
    bar.setAttribute("aria-label", label); bar.setAttribute("role", "group");
    return bar;
  }
  function link(text, href) {
    const a = el("a", "ta-link", text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  function svg(tag, props, text) {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(props)) n.setAttribute(key, value);
    if (text != null) n.textContent = text;
    return n;
  }
  function fact(label, value, cls = "") {
    return box("ta-fact", el("span", "", label), el("b", cls, value));
  }
  function fold(label, ...children) {
    return el("details", "ta-fold", el("summary", "", label), ...children);
  }
  function groupBy(items, key) {
    const groups = new Map();
    for (const item of items) {
      const label = key(item);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(item);
    }
    return groups;
  }

  // A missing quote interrupts a line. One date can carry several selection events.
  function chart(lines, key = null, events = [], indexed = false) {
    const dates = [...new Set(lines.flatMap(l => l.points.map(p => p.date)))].sort();
    const prices = lines.flatMap(l => l.points.map(p => p.close)).filter(finite);
    if (!dates.length || !prices.length) return hint("暂无可核对的收盘序列。");
    const withKey = finite(key);
    const values = withKey ? prices.concat(key) : prices;
    const min = Math.min(...values), max = Math.max(...values);
    const extent = max - min || 1;
    const w = indexed ? 610 : 330, h = indexed ? 214 : 113;
    const x = i => dates.length === 1 ? w / 2 : 24 + (w - 48) * i / (dates.length - 1);
    const y = value => max === min ? h / 2 : 13 + (max - value) * (h - 41) / extent;
    const plot = svg("svg", {viewBox:"0 0 " + w + " " + h, class:"ta-plot", role:"img",
      "aria-label": lines.map(l => l.label + " " + l.points.map(p => p.date + " " + val(p.close)).join("，")).join("。")});
    const readout = box("ta-readout");
    const at = i => {
      const day = dates[i];
      const rows = events.filter(e => e.marketDate === day);
      readout.replaceChildren(day, ...lines.map((line, j) => {
        const a = el("b", "", line.label + " " + val(line.points.find(p => p.date === day)?.close));
        a.style.color = styles[j];
        return a;
      }), rows.length ? "入选 " + rows.map(e => "第" + e.sequence + "期").join("、") : "");
    };
    const guide = withKey ? key : indexed ? 100 : null;
    if (finite(guide)) plot.append(svg("line", {x1:12,x2:w-12,y1:y(guide),y2:y(guide),stroke:"#d9ad68","stroke-dasharray":"4 3"}));
    dates.forEach((day, i) => {
      plot.append(svg("line", {x1:x(i), x2:x(i), y1:5, y2:h-23, stroke:"#ffffff15"}));
      if (i === 0 || i === dates.length - 1 || (i === Math.floor(dates.length / 2) && dates.length > 3))
        plot.append(svg("text", {x:x(i),y:h-5,fill:"#b5cad6","font-size":indexed?15:11,"text-anchor":"middle"}, short(day)));
    });
    lines.forEach(({points}, j) => {
      let d = "", drawing = false;
      for (const {date,close} of points) {
        if (!finite(close)) { drawing = false; continue; }
        const cx = x(dates.indexOf(date)), cy = y(close);
        d += (drawing ? " L" : "M") + cx + " " + cy;
        drawing = true;
        const chosen = events.some(e => e.marketDate === date);
        plot.append(svg("circle", {cx,cy,r:chosen?4.6:3,fill:styles[j],stroke:chosen?"#ffd37f":"none","stroke-width":2}));
      }
      plot.prepend(svg("path", {d,stroke:styles[j],"stroke-width":indexed?2.6:2.2, fill:"none","stroke-linejoin":"round"}));
    });
    const step = w / dates.length;
    dates.forEach((_,i) => {
      const hit = svg("rect", {x:step*i,y:0,width:step,height:h,fill:"transparent"});
      hit.addEventListener("pointerenter", () => at(i));
      hit.addEventListener("click", () => at(i));
      plot.append(hit);
    });
    at(dates.length - 1);
    const range = el("input", "ta-track");
    range.type = "range"; range.min = "0"; range.max = String(dates.length - 1);
    range.value = range.max; range.disabled = dates.length <= 1;
    range.setAttribute("aria-label", "逐日查看价格与入选");
    range.addEventListener("input", () => at(Number(range.value)));
    return box("ta-chart", plot, readout, indexed ? range : null);
  }

  let instance;
  function clear(root) {
    instance?.dispose();
    instance = null;
    root.hidden = true; root.replaceChildren();
  }
  function render(root, dashboard, qualify, open) {
    const previous = instance?.state;
    clear(root);
    const docs = new Map(), inflight = new Map(), errors = new Set();
    const records = new Map((dashboard.research?.history || []).map(r => [r.runId, r]));
    if (dashboard.research?.latest) records.set(dashboard.research.latest.runId, dashboard.research.latest);
    const build = () => window.TigerAtlasData.build(dashboard, docs, qualify);
    let data = build();
    if (!data.periods.length) return;
    const state = previous || {page:"map", mode:"bubbles", days:1, code:null, scan:null, filter:"all",
      chain:null, level:"group", compared:[], follow:false, prior:null, history:null, focus:null, query:""};
    const reports = Boolean(document.getElementById("decision-report"));
    let disposed = false, resize, animation, fittedWidth = 0;
    const left = box("ta-left"), side = el("aside","ta-side");
    const body = box("ta-body", left, side);
    const search = el("input");
    search.type = "search"; search.maxLength = 64; search.autocomplete = "off";
    search.placeholder = "搜索代码或中文名"; search.setAttribute("aria-label", search.placeholder);
    const results = box("ta-results");
    results.hidden = true;
    const nav = box("ta-nav");
    const direct = button(reports ? "完整晨报 ↓" : "完整研究 ↓", () => open("overview"), null, "ta-direct");
    const header = box("ta-header", nav, box("ta-search", search, results), direct);
    const footer = box("ta-foot");
    const frame = box("ta-inner", header, body, footer);
    root.replaceChildren(frame);
    root.hidden = false;

    function load(period) {
      const id = period?.runId;
      if (!reports || records.get(id)?.schemaVersion !== 3 || docs.has(id) || errors.has(id)
          || inflight.has(id) || !/^run-[a-f0-9]{32}$/.test(id)) return;
      const controller = new AbortController();
      inflight.set(id, controller);
      const timer = setTimeout(() => controller.abort(), 12000);
      (async () => {
        try {
          const response = await fetch(original(id), {credentials:"omit", cache:"no-store", signal:controller.signal});
          if (!response.ok || !response.headers.get("Content-Type")?.startsWith("text/html")) throw new Error("REPORT_UNAVAILABLE");
          const markup = await response.text();
          if (disposed) return;
          const doc = new DOMParser().parseFromString(markup, "text/html");
          docs.set(id, doc);
          data = build();
          if (data.periods.find(p => p.runId === id)?.reportStatus !== "verified") errors.add(id);
        } catch (error) {
          if (!disposed) errors.add(id);
        } finally {
          clearTimeout(timer);
          inflight.delete(id);
          if (!disposed) { paint(); if (!results.hidden) find(); }
        }
      })();
    }
    function unavailable(period) {
      if (inflight.has(period.runId)) return hint("正在核对本期晨报与研究编号…");
      if (!errors.has(period.runId)) return hint("本期没有已核验的逐股明细。未披露的项目保留为空。");
      return box("ta-row", hint("本期晨报暂不可核验，仍可查看账簿中的研究记录。"),
        button("重试", () => { docs.delete(period.runId); errors.delete(period.runId); load(period); paint(); }));
    }
    const current = () => state.page === "history"
      ? data.periods.find(p => p.runId === state.history) || data.periods[0] : data.latest;
    const older = p => data.periods.find(row => row.runId === state.prior && row.sequence < p.sequence)
      || data.periods.find(row => row.sequence < p.sequence);
    function go(page, code, scroll = false) {
      state.page = page;
      if (code) state.code = code;
      results.hidden = true;
      search.value = "";
      paint();
      if (scroll) root.scrollIntoView({block:"start"});
    }
    function reveal() {
      if (window.matchMedia("(max-width: 880px)").matches) side.scrollIntoView({block:"start"});
    }
    const choose = code => { state.code = code; paint(); reveal(); };
    const selectScan = code => { state.scan = code; state.filter = "all"; go("scan"); reveal(); };
    function find() {
      const term = search.value.trim().toUpperCase();
      results.hidden = !term;
      if (!term) { results.replaceChildren(); return; }
      const rows = new Map();
      for (const row of [...(data.latest?.stocks || []), ...(data.latest?.pool || []), ...data.periods.flatMap(p => p.stocks)]) {
        if (!rows.has(row.code) && [row.code,row.name,row.industry,row.group].some(s => s.toUpperCase().includes(term))) rows.set(row.code,row);
      }
      const hits = [...rows.values()].sort((a,b) => Number(b.code === term) - Number(a.code === term));
      results.replaceChildren(...hits.map(row => button(row.code + " · " + row.name, () => {
        if (lookup(data.latest, row.code)) go("map",row.code);
        else if (data.latest?.pool.some(c => c.code === row.code)) selectScan(row.code);
        else {
          state.history = data.periods.find(p => lookup(p,row.code)).runId;
          go("history",row.code);
        }
        reveal();
      })));
      if (!hits.length) results.append(hint("未找到相关标的"));
    }
    search.addEventListener("input", find);
    search.addEventListener("focus", find);
    search.addEventListener("keydown", e => {
      if (e.key === "Escape") { results.hidden = true; search.value = ""; }
      if (e.key === "Enter" && !results.hidden && !e.isComposing) results.querySelector("button")?.click();
    });
    frame.addEventListener("focusout", event => { if (!header.contains(event.relatedTarget)) results.hidden = true; });
    frame.addEventListener("pointerdown", event => { if (!header.contains(event.target)) results.hidden = true; });

    function source(period) {
      return reports && period.reportStatus === "verified" ? link("本期原始晨报 ↗",original(period.runId))
        : button("查阅研究记录 ↓", () => open("history"), null, "ta-link");
    }
    function details(period, stock) {
      if (!stock) return box("ta-pad",strong("本期没有个股计划"), hint(records.get(period.runId).summary), source(period));
      const diff = change(stock,state.days);
      const close = stock.before.at(-1)?.close;
      const track = stock.before;
      const matches = stock.appearances.filter(e => e.marketDate === stock.marketDate);
      const actions = box("ta-row", tag(opinion(stock), "gold"), Date.parse(stock.validFor) < Date.now() ? tag("已到期") : null);
      const quote = box("ta-quote", strong(usd(stock.close)), el("b",tone(diff),pct(diff)), hint("近 " + state.days + " 日"));
      const review = fold("核对证据与历次入选 · " + stock.appearances.length,
        hint("生成 " + cn(period.asOf) + " · 发布 " + cn(stock.publishedAt) + "（北京）"),
        hint("本期判断有效至 " + cn(stock.validFor) + "（北京）"),
        strong("为什么关注"), el("p","",stock.why), strong("本期证据"), el("p","",stock.now),
        strong("何时失效"), el("p","",stock.invalidation), strong("风险"), el("p","",stock.risk));
      const item = records.get(period.runId).executionDecisions.find(d => d.symbol === stock.code);
      for (const evidence of item.sources) review.append(link(evidence.title + " ↗",evidence.url));
      if (!item.sources.length) review.append(hint("本期没有引用公司原文。"));
      for (const e of stock.appearances) review.append(button("第 " + e.sequence + " 期 · " + cn(e.asOf).slice(0,10) + " · " +
        short(e.marketDate) + " 收盘 · " + opinion(e), () => {state.history=e.runId; go("history",stock.code,true);}, e.runId === period.runId,"ta-event"));
      const panel = box("ta-pad",
        box("ta-row", box("ta-id", el("h2","",stock.code), hint(stock.name)), actions),
        quote, box("ta-row", hint(short(stock.marketDate) + " 研究收盘 · 美元"), el("span","gold","关键位 " + val(stock.key))),
        chart([{label:stock.code, points:track}],stock.key,stock.appearances),
        finite(close) && val(close)!==val(stock.close) ? hint("刷新收盘 " + usd(close) + "，涨跌使用刷新序列。") : null,
        matches.length > 1 ? hint("同一收盘日有 " + matches.length + " 期研究，价格只计一次。") : null,
        el("h4","","本期判断"), el("p","",stock.summary),
        el("h4","",stock.action === "buy" ? "执行条件" : "还在等什么"), el("p","",stock.condition));
      if (stock.action === "buy") panel.append(hint("纸面参考 " + usd(stock.entryPrice) + " · 止损 " + usd(stock.stopPrice) + " · " + stock.shares + " 股"));
      if (period === data.latest) {
        const peers = period.stocks.filter(row => row.code !== stock.code);
        if (peers.length) panel.append(pick("选择另一只对比走势", [["","＋ 选择另一只对比走势"], ...peers.map(s => [s.code,s.code + " · " + s.name])], "", code => {
          if (code) {state.compared = [stock.code,code]; go("compare",stock.code,true);}
        }));
        panel.append(button("个股深读 ↓", () => open("stocks",stock.code), null, "ta-link"));
      }
      panel.append(review,source(period));
      return panel;
    }

    function table(headers, rows) {
      const header = el("tr", "", ...headers.map(h => el("th","",h)));
      return box("ta-scroll", el("table","ta-table",el("thead","",header),
        el("tbody","",...rows.map(row => el("tr","",...row.map(v => el("td","",v)))))));
    }
    const days = () => buttons({1:"近 1 日",5:"近 5 日"},state.days,key => {state.days=Number(key);paint();},"涨跌周期");
    function ticker(s) {
      return button(box("ta-id",strong(s.code),hint(s.name)),() => choose(s.code),s.code === state.code,"ta-ticker");
    }
    function bubbles(period, rows, selected) {
      const stage = box("ta-stage");
      left.append(stage);
      const width = Math.max(200,stage.clientWidth);
      const height = Math.max(338, Math.min(466, width * .565 + 10));
      const weights = items => items.map(s => Math.abs(change(s,state.days) ?? 0));
      const peak=Math.max(...weights(rows),.01);
      const nodes = [];
      function arrange(items, w, h, offsetX, offsetY) {
        const layout = pack(weights(items), w, h, peak, state.mode !== "bubbles" ? Math.min(70, w*.24, h*.38) : Infinity);
        layout.circles.forEach(({i,x,y,r}) => {
          const s = items[i], delta = change(s,state.days);
          const b = button(strong(s.code), () => choose(s.code), s === selected,"ta-bubble " + tone(delta));
          b.append(el("span","",pct(delta)));
          b.dataset.symbol = s.code;
          b.title = [s.name, s.group, "研究收盘 " + usd(s.close),opinion(s)].join(" · ");
          b.setAttribute("aria-label",s.code + " " + s.name + " " + pct(delta) + "，" + opinion(s));
          Object.assign(b.style,{width: 2*r+"px",height: 2*r+"px",left:(x-r+offsetX)+"px",top:(y-r+offsetY)+"px",
            fontSize: Math.max(9,Math.min(30, r*.38, 2.5*r/Math.max(5,s.code.length))) + "px"});
          nodes.push(b);
        });
        return layout.height;
      }
      let total;
      if (state.mode === "bubbles") {
        total = arrange(rows,width,height,0,0);
      } else {
        const key = {
          group:s=>s.group, direction:s=>({up:"上涨",down:"下跌",flat:finite(change(s,state.days))?"持平":"待补"})[tone(change(s,state.days))],
          action:s=>opinion(s) + (period.pool.find(p => p.code === s.code)?.block ? " · 市场限制" : ""),
        }[state.mode];
        const groups = [...groupBy(rows,key)];
        const cols = Math.min(groups.length, width >= 620 ? 3 : width >= 300 ? 2 : 1);
        const w = width/cols, h = Math.max(132, height/Math.ceil(groups.length/cols) - 32);
        total = 0;
        for (let i = 0; i < groups.length; i+=cols) {
          const n = Math.min(cols, groups.length-i);
          let used = 0;
          for (let j=0;j<n;j++) {
            const [label,items] = groups[i+j], x = j*w;
            const title = box("ta-cluster", label + " · " + items.length);
            Object.assign(title.style, {left:x+"px",top:total+"px",width:w+"px"});
            stage.append(title);
            used = Math.max(used,arrange(items,w,h,x,total+32));
          }
          total += used + 32;
        }
      }
      stage.style.height = total+"px";
      stage.append(...nodes);
      const up = rows.filter(s=>change(s,state.days)>0).length;
      const down = rows.filter(s=>change(s,state.days)<0).length;
      const missing = rows.filter(s=>!finite(change(s,state.days))).length;
      left.append(box("ta-row ta-legend",box("ta-id",el("b","up","↑ "+up+" 涨"),el("b","down","↓ "+down+" 跌"),
        rows.length>up+down ? hint((rows.length-up-down-missing)+" 平 · "+missing+" 待补") : null),hint("涨跌幅绝对值越大，气泡越大")));
    }
    function map(period) {
      const rows = period.stocks;
      left.append(box("ta-row ta-toolbar",buttons(modes,state.mode,m => { state.mode=m; paint(); },"研究视图"),days()));
      const selected = lookup(period,state.code) || rows[0];
      state.code = selected?.code;
      if (!rows.length) left.append(box("ta-pad",hint("本期没有被点名的股票，可从扫描全景查看逐股条件。")));
      else if (state.mode === "list") {
        left.append(table(["股票","收盘","近 "+state.days+" 日","关键位","距关键位","判断"], rows.map(s => [
          ticker(s), usd(s.close), el("span",tone(change(s,state.days)),pct(change(s,state.days))),
          val(s.key), finite(s.key) ? pct(move(s.key,s.close)) : "—", opinion(s),
        ])));
      } else bubbles(period, rows, selected);
      side.append(details(period,selected));
    }

    function scan(period) {
      const rows = period.pool;
      if (!rows.length) {
        left.append(box("ta-pad", unavailable(period)));
        side.append(box("ta-pad",strong("逐股检查"),hint("仅列出本期已核验结果，不按观察名单倒推。")));
        return;
      }
      const filters = {
        all:["扫描",()=>true], quotes:["行情可用",s=>s.quote], passed:["基础通过",s=>s.ok], failed:["未通过",s=>s.ok===false],
        shape:["形态通过",s=>s.setup], block:["市场限制",s=>s.block], watch:["观察",s=>s.watch], buy:["计划",s=>s.action==="buy"],
      };
      const stats = box("ta-filters");
      for (const [id,[title,test]] of Object.entries(filters)) stats.append(button(fact(title,rows.filter(test).length),() => {
        state.filter=id; state.scan=null; paint();
      },id===state.filter));
      const list = rows.filter(filters[state.filter][1]);
      const current = list.find(s => s.code === state.scan) || list[0];
      const grid = box("ta-matrix");
      for (const row of list) {
        const b = button(row.code,()=>{state.scan=row.code; paint(); reveal();},row===current,
          row.action==="buy"?"plan":row.watch?"watch":row.block?"block":row.ok===false?"reject":row.ok?"pass":"unknown");
        b.title = row.name+" · 基础 "+tri(row.ok)+" · "+opinion(row);
        b.setAttribute("aria-label",row.code+" "+b.title);
        grid.append(b);
      }
      left.append(box("ta-pad",stats,hint("检查范围有交集，点击数字筛选。格子按计划、观察、市场限制、基础结果的顺序着色。"),
        box("ta-chips",tag("计划","up"),tag("观察","gold"),tag("市场限制","lilac"),tag("基础未通过","down"),tag("基础通过","sky")),
        list.length ? grid : hint("本期没有符合这一条件的股票。")));
      if (!current) {side.append(box("ta-pad",source(period)));return;}
      const pick = lookup(period,current.code);
      const reasons = new Map([["no_entry_setup","未出现入场形态"],["market_block","市场限制"],
        ["price","价格条件"],["atr","波动幅度（ATR）"]]);
      const reason = (result, why) => {
        const label = why.split("、").map(code => reasons.get(code) || code).join("、");
        const detail = el("span","",[tri(result),label].filter(Boolean).join(" · "));
        if (why) detail.title = why;
        return detail;
      };
      const metrics = [
        ["行情数据",current.quote === true ? "可用" : current.quote === false ? "不可用" : "未披露"],
        ["基础筛选",reason(current.ok,current.reason)], ["入场形态",reason(current.setup,current.setupReason)],
        ["逐股数值资格",current.block ? "市场限制" : current.riskReason || (pick?.action === "buy" ? "已有批准计划" : "见原始检查")],
        ["模型动作",opinion(current)],["所属赛道",current.group],
      ];
      side.append(box("ta-pad",box("ta-row",el("h2","",current.code),tag(current.name)),
        hint(current.industry), ...metrics.map(([k,v]) => fact(k,v)),pick ? button("进入个股判断 →",()=>go("map",pick.code,true),null,"ta-primary") : null,
        hint("未评估与未通过分开记录。未被模型点名的标的没有个股建议。"),source(period)));
    }

    function chains(period) {
      const recordsInPeriod = new Map(period.pool.map(s=>[s.code,s]));
      for (const s of period.stocks) recordsInPeriod.set(s.code,s);
      const groups = groupBy([...recordsInPeriod.values()],s=>s[state.level]);
      const scores = new Map(period.chains.map(c=>[groupName(c.name),c]));
      if (state.level==="group") for (const name of scores.keys()) if (!groups.has(name)) groups.set(name,[]);
      const order = [...groups.keys()].sort((a,b)=> Number(a==="未标注")-Number(b==="未标注")
        || (scores.get(b)?.score ?? -1)-(scores.get(a)?.score ?? -1) || groups.get(b).length-groups.get(a).length);
      const selected = groups.has(state.chain) ? state.chain : order[0];
      const top = box("ta-pad",box("ta-row",el("h3","","市场 → "+(state.level==="group"?"产业链":"行业")+" → 公司"),
        buttons({group:"产业链",industry:"行业"},state.level,key=>{state.level=key;state.chain=null;paint();},"分类")),
        fold("本期市场环境与研究结论",el("p","",records.get(period.runId).summary)));
      const tiles = box("ta-tiles");
      if (!period.chains.length && state.level==="group") top.append(unavailable(period));
      for (const name of order) {
        const cycle = state.level==="group" && scores.get(name);
        const items=groups.get(name);
        const members=items.filter(s=>s.action);
        const tile=button(box("ta-row",strong(name),el("b","gold",cycle ? val(cycle.score) : items.length+" 只")),
          ()=>{state.chain=name;state.focus=null;paint();reveal();},selected===name,"ta-tile");
        if (cycle && finite(cycle.score)) {
          const meter=el("meter");meter.min=0;meter.max=10;meter.value=cycle.score;
          meter.setAttribute("aria-label","景气 "+val(cycle.score));tile.append(meter);
        }
        tile.append(hint([cycle?.phase,cycle?.hot?"热区":null,"模型点名 "+members.length+" 只"].filter(Boolean).join(" · ")));
        if (members.length) tile.append(box("ta-chips",...members.map(s=>tag(s.code,tone(change(s,1))))));
        tiles.append(tile);
      }
      top.append(tiles,hint("景气为本期报告评分，颜色表示被点名股票近 1 日涨跌。仅使用报告明确标注的赛道归属。"));
      left.append(top);
      if (!selected) {side.append(box("ta-pad",source(period)));return;}
      const cycle = state.level==="group" && scores.get(selected);
      const companies=groups.get(selected);
      const focus=companies.find(s=>s.code===state.focus);
      if (focus) {
        side.append(box("ta-back",button("← "+selected,()=>{state.focus=null;paint();},null,"ta-link")));
        if (focus.action) side.append(details(period,focus));
        else side.append(box("ta-pad",el("h2","",focus.code),hint(focus.name),fact("基础筛选",tri(focus.ok)),fact("入场形态",tri(focus.setup)),button("查看逐股检查 →",()=>selectScan(focus.code),null,"ta-primary")));
        return;
      }
      const detail=box("ta-pad",el("h2","",selected));
      if (cycle) {
        detail.append(fact("景气",val(cycle.score)+" / 10"),fact("所处阶段",cycle.phase),fact("领涨环节",cycle.leader),fact("轮动",cycle.rotation));
        const earlier = data.periods.filter(p=>p.sequence<period.sequence);
        const recent = earlier.slice(0,4);
        if (recent.length) {
          detail.append(el("h4","","历期景气"));
          for (const p of [period,...recent]) {
            const value=p.chains.find(c=>groupName(c.name)===selected);
            detail.append(button("第 "+p.sequence+" 期 · "+short(p.marketDate)+"  "+(value?val(value.score)+" "+value.phase:inflight.has(p.runId)?"核对中":"未披露"),
              ()=>{state.history=p.runId;go("history",null,true);},null,"ta-event"));
          }
        }
      }
      detail.append(el("h4","","已标注公司 · "+companies.length));
      if (!companies.length) detail.append(hint("本期没有明确标注在此链的标的。"));
      detail.append(box("ta-companies",...companies.map(s=>button(s.code+" · "+s.name,()=>{state.focus=s.code;paint();},null,"ta-event"))),source(period));
      side.append(detail);
    }

    function comparison(period) {
      const sourceRows = period.stocks;
      const options = new Map();
      const series = s => state.follow ? s.after : s.before;
      for (const s of sourceRows) options.set(s.code,{label:s.code,members:[series(s)]});
      const bench = dashboard.recommendationHistory?.benchmark;
      const allDays = [...new Set(sourceRows.flatMap(s => series(s).map(p=>p.date)))].sort();
      if (bench && allDays.some(d=>finite(bench[d]))) options.set("@spy",{label:"基准 SPY",members:[allDays.map(date=>({date,close:bench[date]}))]});
      function basket(id,label,stocks) {
        if (stocks.length) options.set("@"+id,{label:label+" · "+stocks.length+" 只",members:stocks.map(series)});
      }
      basket("watch","观察等权",sourceRows.filter(s=>s.action==="watch"));
      for (const [name,stocks] of groupBy(sourceRows,s=>s.group)) {
        if (name!=="未标注") basket("chain"+name,name+"点名股",stocks);
      }
      state.compared=state.compared.filter(id=>options.has(id));
      if (!state.compared.length) state.compared=[...options.keys()].slice(0,2);
      const active=state.compared.map(key=>options.get(key));
      const overlay=compare(active);
      const top=box("ta-pad",box("ta-row",el("h3","","同日起点 · 100"),buttons({before:"入选前",after:"入选后"},state.follow?"after":"before",v=>{state.follow=v==="after";paint();},"观察区间")));
      const controls=box("ta-pad",el("h3","","对比标的"),hint("选择 1 至 6 组，点击已选项移除。"));
      const edit=box("ta-chips");
      for (const [id,group] of options) {
        const selected=state.compared.includes(id);
        const b=button(group.label,()=>{
          state.compared=selected?state.compared.filter(key=>key!==id):[...state.compared,id];
          paint();
        },selected);
        b.disabled=selected ? active.length===1 : active.length>=6;
        edit.append(b);
      }
      controls.append(edit,hint("产业链与观察组仅含当期点名的股票，期初等权。没有完整基准时不显示基准线。"));
      if (overlay) {
        const {dates,lines}=overlay;
        top.append(hint(dates[0]+" — "+dates.at(-1)+" · "+dates.length+" 个共同收盘日"),chart(lines,null,[],true),
          ...lines.map(({label,points},i)=>{
            const end=points.at(-1).close-100;
            const name=strong(label); name.style.color=styles[i];
            return box("ta-row",name,el("b",tone(end),pct(end)));
          }));
      } else top.append(box("ta-empty",strong("共同收盘日不足两个"),hint("可切换观察区间或调整标的。缺失日期不补价。")));
      top.append(hint(state.follow?"以研究所用收盘为起点，跟踪最多 5 个后续交易日。未模拟成交、滑点或费用。":"入选前的历史涨跌仅说明价格变化，不能计作入选后的收益。"),
        hint("只使用各成员均有价格的共同日期。虚线为起点 100。"));
      left.append(top); side.append(controls);
    }

    function review(period) {
      const prior=older(period);
      if (!prior) {left.append(box("ta-pad",hint("尚无可对照的上一期。")));side.append(details(period,period.stocks[0]));return;}
      const all=[...new Set([...period.stocks,...prior.stocks].map(s=>s.code))];
      const before=prior.stocks.map(s=>s.code), after=period.stocks.map(s=>s.code);
      const a=[...before,...after.filter(code=>!before.includes(code))];
      const b=[...after,...before.filter(code=>!after.includes(code))];
      if (!all.includes(state.code)) state.code=all[0];
      const old=lookup(prior,state.code), now=lookup(period,state.code);
      const labels=rows=>rows.map(x=>[x.runId,"第 "+x.sequence+" 期 · "+short(cn(x.asOf))]);
      const top=box("ta-pad",box("ta-row",
        pick("较早研究",labels(data.periods.filter(p=>p.sequence<period.sequence)),prior.runId,id=>{state.prior=id;paint();}),
        pick("较近研究",labels(data.periods.slice(0,-1)),period.runId,id=>{state.review=id;state.prior=null;paint();})),
        hint(period.marketDate && prior.marketDate===period.marketDate ? "两期共用 "+period.marketDate+" 收盘。连线只表示名单次序变化。" :
          (prior.marketDate||"各股收盘")+" → "+(period.marketDate||"各股收盘")+" · 名单次序不代表收益排名。"));
      const rank=(arr,code)=>arr.includes(code)?String(arr.indexOf(code)+1).padStart(2,"0"):"—";
      const lane=(list,source)=>box("ta-lane",...list.map(code=>button(rank(source,code)+"  "+code,()=>choose(code),state.code===code,source.includes(code)?"":"ta-ghost")));
      const links=svg("svg",{class:"ta-lines",viewBox:"0 0 100 "+Math.max(1,all.length*38),preserveAspectRatio:"none","aria-hidden":"true"});
      links.style.height=Math.max(1,all.length*38)+"px";
      for (const code of a) {
        const y=a.indexOf(code)*38+19, z=b.indexOf(code)*38+19;
        const path=svg("path",{d:"M0 "+y+" C40 "+y+" 60 "+z+" 100 "+z,fill:"none",
          stroke:code===state.code?"#ffc971":"#4a8092","stroke-width":code===state.code?3:1.5,
          "vector-effect":"non-scaling-stroke","stroke-dasharray":before.includes(code)&&after.includes(code)?"none":"4 5"});
        path.addEventListener("click",()=>choose(code));
        if (code===state.code) links.append(path); else links.prepend(path);
      }
      top.append(box("ta-flow",lane(a,before),links,lane(b,after)),hint("虚线表示新增或移出。点击任一端的股票，核对当时的原话。"));
      left.append(top);
      const panel=box("ta-pad",el("h2","",state.code||"无点名股"));
      if (old && now) panel.append(fact("收盘",usd(old.close)+" → "+usd(now.close)),fact("关键位",val(old.key)+" → "+val(now.key)),
        fact("判断",opinion(old)+" → "+opinion(now)),hint(old.condition===now.condition?"两期复核条件相同。":"复核条件文字有变化。"));
      for (const [p,stock] of [[prior,old],[period,now]]) {
        panel.append(el("h4","","第 "+p.sequence+" 期 · "+shortAction(stock)));
        if (stock) panel.append(el("p","",stock.condition),fold("当期证据与失效条件",el("p","",stock.now),el("p","",stock.invalidation)));
        panel.append(source(p));
      }
      side.append(panel);
    }

    function timeline(period) {
      const items=[...data.periods].reverse();
      const range=el("input","ta-track");
      range.type="range"; range.min="0";range.max=String(items.length-1);
      range.value=String(items.indexOf(period));range.disabled=items.length===1;
      range.setAttribute("aria-label","按期回放");
      const setPeriod=i=>{state.history=items[i].runId;paint();};
      range.addEventListener("input",()=>{
        state.history=items[Number(range.value)].runId;
        const p=current();
        load(p);
        title.textContent=label(p);
        plot.replaceChildren(historyTable(p));
        side.replaceChildren(details(p,lookup(p,state.code)||p.stocks[0]));
      });
      range.addEventListener("change",()=>setPeriod(Number(range.value)));
      const label=p=>"第 "+p.sequence+" 期 · "+cn(p.asOf).slice(0,10);
      const title=el("h3","",label(period));
      const steps=box("ta-chips", ...items.map((p,i)=>button("第 "+p.sequence+" 期",()=>setPeriod(i),p===period)));
      const historyTable=p=>{
        const subset=p.stocks;
        const rows=subset.map(s=>[ticker(s),opinion(s),usd(s.close),...[1,3,5].map(n=>{
          const delta=change(s,n,true);
          return el("span",tone(delta),pct(delta));
        })]);
        const scored=subset.map(s=>change(s,5,true)).filter(finite);
        const context=box("",hint("行情 "+(p.marketDate||"见各股")+" · 扫描 "+p.universeSize+" 只 · 以下为研究收盘后的价格变化"),
          fold("查看当期市场判断",el("p","",records.get(p.runId).summary)),table(["股票","判断","冻结收盘","后 1 日","后 3 日","后 5 日"],rows),
          hint("第 5 日具备首尾价格 "+scored.length+" / "+subset.length+" 只"+(scored.length?"，其中上涨 "+scored.filter(v=>v>0).length+" 只。":"。")+"使用同一刷新序列，未按实际成交核算。"));
        if (p.chains.length) context.append(el("h4","","当期产业链景气"),box("ta-chips",...p.chains.map(c=>tag(groupName(c.name)+" "+val(c.score)))));
        else context.append(unavailable(p));
        return context;
      };
      const plot=box("",historyTable(period));
      left.append(box("ta-pad",box("ta-row",title,tag("北京时间")),range,steps,plot));
      const stock=lookup(period,state.code)||period.stocks[0];
      state.code=stock?.code;
      side.append(details(period,stock));
    }

    function paint() {
      if (disposed) return;
      const focused=document.activeElement;
      const restore=frame.contains(focused)&&focused!==search && ["BUTTON","SELECT","INPUT"].includes(focused.tagName)
        ? [focused.tagName,focused.getAttribute("aria-label")||focused.textContent] : null;
      const positions=new Map([...left.querySelectorAll(".ta-bubble")].map(b=>[b.dataset.symbol,b.getBoundingClientRect()]));
      left.replaceChildren(); side.replaceChildren();
      nav.replaceChildren(...Object.entries(pages).map(([key,title])=>button(title,()=>go(key),key===state.page)));
      const period=state.page==="review" ? data.periods.slice(0,-1).find(p=>p.runId===state.review)||data.latest : current();
      if (!period) {
        left.append(box("ta-pad",hint("本期研究未通过完整核验。可从时间轴复核以前的研究。")));
        footer.replaceChildren();
        return;
      }
      load(period);
      if (state.page==="review") load(older(period));
      if (state.page==="chains") data.periods.slice(1,5).forEach(load);
      ({map,scan,chains,compare:comparison,review,history:timeline})[state.page](period);
      footer.replaceChildren(box("ta-id",strong("第 "+period.sequence+" 期"),hint("美股收盘 "+(period.marketDate||"见个股")+" · 北京生成 "+cn(period.asOf))),
        box("ta-id",button("历史研究 ↓",()=>open("history")),button("核验记录 ↓",()=>{
          const proof=document.getElementById("verification");
          proof.open=true; proof.scrollIntoView({block:"start"});
        }),button("真实账户 →",()=>document.getElementById("main-tab-account").click())));
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        for (const b of left.querySelectorAll(".ta-bubble")) {
          const old=positions.get(b.dataset.symbol);
          if (!old) continue;
          const next=b.getBoundingClientRect();
          if (!next.width) continue;
          const x=old.left+old.width/2-next.left-next.width/2;
          const y=old.top+old.height/2-next.top-next.height/2;
          if (Math.abs(x)+Math.abs(y)+Math.abs(old.width-next.width)>1)
            b.animate([{transform:"translate("+x+"px,"+y+"px) scale("+old.width/next.width+")"},{transform:"none"}],
              {duration:430,easing:"cubic-bezier(.2,.76,.22,1)"});
        }
      }
      if (restore && !focused.isConnected) {
        const next=[...frame.querySelectorAll(restore[0])].find(n=>(n.getAttribute("aria-label")||n.textContent)===restore[1]);
        next?.focus({preventScroll:true});
      }
      fittedWidth=left.clientWidth;
    }
    resize = new ResizeObserver(() => {
      if (left.clientWidth && fittedWidth!==left.clientWidth) {
        cancelAnimationFrame(animation);
        animation=requestAnimationFrame(paint);
      }
    });
    resize.observe(left);
    instance={state,dispose(){
      disposed=true;resize.disconnect();cancelAnimationFrame(animation);
      for (const controller of inflight.values()) controller.abort();
    }};
    paint();
  }
  window.TigerAtlas=Object.freeze({render,clear});
})();
