/**
 * SmartGATE — Frontend Application Controller
 * Connects the SmartGATE UI to the Python RAG Backend (/chat, /api/mock-test, /api/materials, /api/status)
 */

(function () {
  "use strict";

  // Determine Backend Base URL (works seamlessly when served on :8000 or embedded in Streamlit :8501)
  const API_BASE = (function () {
    if (window.SMARTGATE_API_BASE) return window.SMARTGATE_API_BASE;
    const { protocol, hostname, port } = window.location;
    const effectiveHost = hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : (hostname || "127.0.0.1");
    if (port === "8501" || port === "8502" || protocol === "blob:" || protocol === "data:") {
      return `http://${effectiveHost}:8000`;
    }
    if (hostname === "0.0.0.0") {
      return `http://127.0.0.1${port ? `:${port}` : ""}`;
    }
    return "";
  })();

  // ==================== UI SAMPLE DATA ====================
  const DEMO_CONVERSATIONS = [
    {
      id: "conv-dbms-norm",
      title: "What is normalization in DBMS?",
      timestamp: "Yesterday",
      subject: "DBMS",
      isDemo: true,
      promptOnSelect: "What is normalization in DBMS? Explain 1NF, 2NF, 3NF, and BCNF for GATE CSE.",
    },
    {
      id: "conv-cn-q",
      title: "Give GATE level question on CN",
      timestamp: "Yesterday",
      subject: "Computer Networks",
      isDemo: true,
      promptOnSelect: "Give a GATE level numerical question on TCP congestion control and sliding window in Computer Networks.",
    },
    {
      id: "conv-tcp-udp",
      title: "Difference between TCP and UDP",
      timestamp: "2 days ago",
      subject: "Computer Networks",
      isDemo: true,
      promptOnSelect: "Explain the key differences between TCP and UDP headers and connection semantics for GATE CSE.",
    },
  ];

  const SEARCHABLE_TOPICS = [
    { title: "Deadlock & Coffman Conditions", subject: "Operating Systems", query: "Explain deadlock in Operating Systems for GATE CSE." },
    { title: "Banker's Algorithm & Safe State", subject: "Operating Systems", query: "Explain Banker's Algorithm with an example for GATE CSE." },
    { title: "CPU Scheduling & Turnaround Time", subject: "Operating Systems", query: "Compare SRTF, Round Robin, and Priority Scheduling in OS." },
    { title: "Virtual Memory, Paging & TLB Hit Ratio", subject: "Operating Systems", query: "Explain Effective Memory Access Time (EMAT) with TLB and Page Faults." },
    { title: "Normalization (1NF, 2NF, 3NF, BCNF)", subject: "DBMS", query: "Explain functional dependencies and normal forms (3NF vs BCNF) in DBMS." },
    { title: "B+ Trees & Indexing", subject: "DBMS", query: "How to calculate order and height of a B+ Tree in GATE DBMS?" },
    { title: "Transaction Serializability & Conflict Graph", subject: "DBMS", query: "Explain Conflict Serializability and View Serializability in DBMS." },
    { title: "Dijkstra, Bellman-Ford & Shortest Paths", subject: "DSA", query: "Compare Time Complexity of Dijkstra's and Bellman-Ford algorithms." },
    { title: "Master Theorem & Recurrence Relations", subject: "DSA", query: "State the Master Theorem and solve typical GATE recurrence examples." },
    { title: "AVL Trees, Red-Black Trees & Heaps", subject: "DSA", query: "Explain AVL tree rotations and min/max nodes in height h." },
    { title: "IPv4 Subnetting & CIDR Supernetting", subject: "Computer Networks", query: "Explain CIDR subnet mask calculations and longest prefix matching in CN." },
    { title: "TCP Congestion Control & Slow Start", subject: "Computer Networks", query: "Explain TCP Slow Start, Congestion Avoidance, and threshold changes." },
    { title: "Cache Memory Mapping (Direct, Associative)", subject: "COA", query: "Compare Direct Mapped, Set-Associative, and Fully Associative Cache tag bits." },
    { title: "5-Stage Instruction Pipelining & Hazards", subject: "COA", query: "Explain Structural, Data (RAW/WAR/WAW), and Control Hazards in COA." },
    { title: "DFA, NFA, Regular Languages & Pumping Lemma", subject: "TOC", query: "Summarize closure properties of Regular, CFL, Decidable, and RE languages." },
    { title: "LL(1), LR(0), SLR(1), LALR(1) & CLR(1) Parsers", subject: "Compiler Design", query: "Compare power and table sizes of LL(1), SLR(1), LALR(1), and CLR(1) parsers." },
    { title: "K-Maps, Boolean Algebra & Sequential Circuits", subject: "Digital Logic", query: "Explain setup time, hold time, and maximum clock frequency in sequential circuits." },
    { title: "Eigenvalues, Rank & Linear Equations", subject: "Engineering Mathematics", query: "Summarize key properties of Eigenvalues and Rank of a Matrix for GATE." },
    { title: "Graph Theory, Planarity & Propositional Logic", subject: "Discrete Mathematics", query: "Explain Euler's formula for planar graphs and Pigeonhole Principle." },
  ];

  // ==================== APPLICATION STATE ====================
  const state = {
    currentView: "chat",
    selectedSubject: "Operating Systems",
    materialScope: localStorage.getItem("smartgate_material_scope") || "Notes + PYQs",
    answerStyle: localStorage.getItem("smartgate_answer_style") || "Detailed",
    theme: localStorage.getItem("smartgate_theme") || "light",
    isSending: false,
    activeConversationId: "conv-" + Date.now(),
    messages: [],
    conversations: loadStoredJson("smartgate_conversations", DEMO_CONVERSATIONS),
    bookmarks: loadStoredJson("smartgate_bookmarks", []),
     reactions: loadStoredJson("smartgate_reactions", {}),
    sessionStats: loadStoredJson("smartgate_session_stats", {
      baseAccuracy: 72,
      baseQuestions: 348,
      baseMockTests: 12,
      baseStudyHours: 28,
      sessionCorrect: 0,
      sessionAttempted: 0,
      sessionMockTests: 0,
      weakTopics: [],
    }),
    materials: [],
    materialTypeFilter: "all",
    backendReady: true,
    hasProviderKey: true,
  };

  function sanitizeStoredConversations(value) {
    if (!Array.isArray(value)) return [];

    const sanitized = value.filter((conv) => {
      const id = String(conv?.id || "");
      const title = String(conv?.title || "");
      const messages = Array.isArray(conv?.messages) ? conv.messages : [];
      const hasDeadlockSample =
        id === "conv-deadlock" ||
        title.toLowerCase().includes("deadlock") ||
        messages.some((msg) => {
          const text = String(msg?.content || msg?.promptText || msg?.plainText || "").toLowerCase();
          return text.includes("deadlock") || text.includes("coffman conditions");
        });

      return !hasDeadlockSample;
    });

    return sanitized.length ? sanitized : [];
  }

  function loadStoredJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;

      const parsed = JSON.parse(raw);
      if (key === "smartgate_conversations") {
        const cleaned = sanitizeStoredConversations(parsed);
        if (cleaned.length !== (Array.isArray(parsed) ? parsed.length : 0)) {
          localStorage.setItem(key, JSON.stringify(cleaned));
        }
        return cleaned;
      }

      return parsed;
    } catch (_e) {
      return fallback;
    }
  }

  function saveStoredJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_e) {
      // Ignore quota errors
    }
  }

  // ==================== SAFE HTML & MARKDOWN HELPERS ====================
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function splitTableRow(rowStr) {
    let trimmed = rowStr.trim();
    // Protect escaped pipes
    const protectedStr = trimmed.replace(/\\\|/g, "@@ESCAPED_PIPE@@");
    let s = protectedStr;
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.replace(/@@ESCAPED_PIPE@@/g, "|").trim());
  }

  function isTableSeparator(line) {
    const trimmed = (line || "").trim();
    if (!trimmed.includes("|")) return false;
    const cells = splitTableRow(trimmed);
    if (cells.length === 0) return false;
    return cells.every((c) => /^:?-+:?$/.test(c.trim()));
  }

  function getTableAlignment(sep) {
    const s = (sep || "").trim();
    const left = s.startsWith(":");
    const right = s.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  }

  function renderSafeMarkdown(rawText) {
    if (!rawText) return "";

    // 1. Extract fenced code blocks
    const codeBlocks = [];
    let text = String(rawText).replace(/```(\w*)\r?\n([\s\S]*?)```/g, function (_match, lang, code) {
      const idx = codeBlocks.length;
      codeBlocks.push(
        `<pre><code class="lang-${escapeHtml(lang)}">${escapeHtml(code.trim())}</code></pre>`
      );
      return `@@CODEBLOCK_${idx}@@`;
    });

    // 2. Extract display math blocks ($$...$$)
    const mathBlocks = [];
    text = text.replace(/\$\$([\s\S]*?)\$\$/g, function (_match, math) {
      const idx = mathBlocks.length;
      mathBlocks.push(`<div class="ai-math-block">${escapeHtml(math.trim())}</div>`);
      return `@@MATHBLOCK_${idx}@@`;
    });

    const lines = text.split(/\r?\n/);
    const htmlParts = [];
    let inUl = false;
    let inOl = false;
    let inBlockquote = false;
    let bqLines = [];

    function closeLists() {
      if (inUl) {
        htmlParts.push("</ul>");
        inUl = false;
      }
      if (inOl) {
        htmlParts.push("</ol>");
        inOl = false;
      }
    }

    function flushBlockquote() {
      if (inBlockquote && bqLines.length > 0) {
        htmlParts.push(`<blockquote>${bqLines.map(formatInline).join("<br/>")}</blockquote>`);
        inBlockquote = false;
        bqLines = [];
      }
    }

    function formatInline(line) {
      let safe = escapeHtml(line);
      // Inline code
      safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>");
      // Bold
      safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      safe = safe.replace(/__([^_]+)__/g, "<strong>$1</strong>");
      // Italic
      safe = safe.replace(/(^|[^\*])\*([^\*]+)\*([^\*]|$)/g, "$1<em>$2</em>$3");
      safe = safe.replace(/(^|[^_])_([^_]+)_([^_]|$)/g, "$1<em>$2</em>$3");
      // Inline math ($...$)
      safe = safe.replace(/\$([^$]+)\$/g, '<span class="ai-math">$1</span>');
      return safe;
    }

    let i = 0;
    while (i < lines.length) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      if (!trimmed) {
        closeLists();
        flushBlockquote();
        i++;
        continue;
      }

      // Check code block placeholder
      if (/^@@CODEBLOCK_\d+@@$/.test(trimmed)) {
        closeLists();
        flushBlockquote();
        htmlParts.push(trimmed);
        i++;
        continue;
      }

      // Check math block placeholder
      if (/^@@MATHBLOCK_\d+@@$/.test(trimmed)) {
        closeLists();
        flushBlockquote();
        htmlParts.push(trimmed);
        i++;
        continue;
      }

      // Check Blockquote (> ...)
      const bqMatch = trimmed.match(/^>\s?(.*)$/);
      if (bqMatch) {
        closeLists();
        inBlockquote = true;
        bqLines.push(bqMatch[1]);
        i++;
        continue;
      } else {
        flushBlockquote();
      }

      // Check Table Header & Separator
      if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        closeLists();
        flushBlockquote();

        const headerCells = splitTableRow(trimmed);
        const sepCells = splitTableRow(lines[i + 1]);
        const alignments = sepCells.map(getTableAlignment);

        let tableHtml = '<div class="ai-table-wrapper"><table class="ai-table"><thead><tr>';
        headerCells.forEach((cell, idx) => {
          const align = alignments[idx] || "left";
          tableHtml += `<th style="text-align:${align}">${formatInline(cell)}</th>`;
        });
        tableHtml += "</tr></thead><tbody>";

        i += 2; // skip header and separator
        while (i < lines.length && lines[i].trim().includes("|") && !isTableSeparator(lines[i])) {
          const rowCells = splitTableRow(lines[i]);
          tableHtml += "<tr>";
          for (let c = 0; c < headerCells.length; c++) {
            const cell = rowCells[c] || "";
            const align = alignments[c] || "left";
            tableHtml += `<td style="text-align:${align}">${formatInline(cell)}</td>`;
          }
          tableHtml += "</tr>";
          i++;
        }
        tableHtml += "</tbody></table></div>";
        htmlParts.push(tableHtml);
        continue;
      }

      // Check Headings
      const h4Match = trimmed.match(/^####\s+(.+)$/);
      if (h4Match) {
        closeLists();
        flushBlockquote();
        htmlParts.push(`<h4>${formatInline(h4Match[1])}</h4>`);
        i++;
        continue;
      }

      const h3Match = trimmed.match(/^###\s+(.+)$/);
      if (h3Match) {
        closeLists();
        flushBlockquote();
        htmlParts.push(`<h3>${formatInline(h3Match[1])}</h3>`);
        i++;
        continue;
      }

      const h2Match = trimmed.match(/^##\s+(.+)$/);
      if (h2Match) {
        closeLists();
        flushBlockquote();
        htmlParts.push(`<h3>${formatInline(h2Match[1])}</h3>`);
        i++;
        continue;
      }

      const h1Match = trimmed.match(/^#\s+(.+)$/);
      if (h1Match) {
        closeLists();
        flushBlockquote();
        htmlParts.push(`<h2>${formatInline(h1Match[1])}</h2>`);
        i++;
        continue;
      }

      // Check Horizontal Divider
      if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
        closeLists();
        flushBlockquote();
        htmlParts.push('<hr class="ai-divider" />');
        i++;
        continue;
      }

      // Check Unordered List
      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        flushBlockquote();
        if (inOl) {
          htmlParts.push("</ol>");
          inOl = false;
        }
        if (!inUl) {
          htmlParts.push("<ul>");
          inUl = true;
        }
        htmlParts.push(`<li>${formatInline(ulMatch[1])}</li>`);
        i++;
        continue;
      }

      // Check Ordered List
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        flushBlockquote();
        if (inUl) {
          htmlParts.push("</ul>");
          inUl = false;
        }
        if (!inOl) {
          htmlParts.push("<ol>");
          inOl = true;
        }
        htmlParts.push(`<li>${formatInline(olMatch[1])}</li>`);
        i++;
        continue;
      }

      // Default Paragraph
      closeLists();
      flushBlockquote();
      htmlParts.push(`<p>${formatInline(trimmed)}</p>`);
      i++;
    }

    closeLists();
    flushBlockquote();

    let output = htmlParts.join("\n");
    codeBlocks.forEach((blockHtml, idx) => {
      output = output.replace(`@@CODEBLOCK_${idx}@@`, blockHtml);
    });
    mathBlocks.forEach((mathHtml, idx) => {
      output = output.replace(`@@MATHBLOCK_${idx}@@`, mathHtml);
    });
    return output;
  }

  function getCurrentTimeFormatted() {
    const now = new Date();
    return now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function showToast(message) {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const item = document.createElement("div");
    item.className = "toast-item";
    item.textContent = message;
    container.appendChild(item);
    setTimeout(() => {
      item.remove();
    }, 2800);
  }

  // ==================== AVATAR SVG TEMPLATES ====================
  function getUserAvatarSvg() {
    return `
      <svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="18" cy="18" r="18" fill="#DBEAFE" />
        <circle cx="18" cy="13.5" r="6" fill="#2563EB" />
        <path d="M7.5 31C9.5 25.2 13.4 22.5 18 22.5C22.6 22.5 26.5 25.2 28.5 31" fill="#2563EB" />
      </svg>
    `;
  }

  function getBotAvatarSvg() {
    return `
      <svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="20" cy="20" r="19" fill="#EFF6FF" stroke="#BFDBFE" stroke-width="1.4" />
        <line x1="20" y1="6.5" x2="20" y2="11" stroke="#3B82F6" stroke-width="2" stroke-linecap="round" />
        <circle cx="20" cy="6" r="2" fill="#2563EB" />
        <rect x="7.5" y="16" width="3" height="8" rx="1.5" fill="#3B82F6" />
        <rect x="29.5" y="16" width="3" height="8" rx="1.5" fill="#3B82F6" />
        <rect x="10" y="11" width="20" height="18" rx="7" fill="#FFFFFF" stroke="#93C5FD" stroke-width="1.3" />
        <rect x="12.8" y="14.5" width="14.4" height="8.5" rx="4" fill="#0F172A" />
        <circle cx="16.8" cy="18.7" r="1.9" fill="#38BDF8" />
        <circle cx="23.2" cy="18.7" r="1.9" fill="#38BDF8" />
        <path d="M17.5 25.5Q20 27.2 22.5 25.5" stroke="#3B82F6" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    `;
  }

  // ==================== EMPTY STATE & MESSAGE STREAM ====================
  function renderEmptyChatState() {
    const subject = state.selectedSubject || "Operating Systems";

    const subjectSuggestions = {
      "Operating Systems": [
        { icon: "⚙️", text: "Explain Banker's Algorithm with a safe sequence example", query: "Explain Banker's Algorithm with a safe sequence example for GATE CSE." },
        { icon: "📊", text: "Compare CPU Scheduling: Round Robin vs SRTF vs Priority", query: "Compare SRTF, Round Robin, and Priority Scheduling in OS with a table." },
        { icon: "🧠", text: "Explain Virtual Memory, Paging, and TLB Hit Ratio (EMAT)", query: "Explain Effective Memory Access Time (EMAT) calculation with TLB hit ratio and Page Faults for GATE." },
        { icon: "🔄", text: "Compare Paging vs Segmentation in detail", query: "Compare Paging and Segmentation in Operating Systems with a comparison table." },
      ],
      "DSA": [
        { icon: "📊", text: "Compare Greedy Algorithms vs Dynamic Programming", query: "Compare Greedy Algorithms and Dynamic Programming in detail with a comparison table for GATE CSE." },
        { icon: "🌳", text: "Explain AVL Tree rotations with balance factor example", query: "Explain AVL Tree rotations (LL, RR, LR, RL) with an example for GATE CSE." },
        { icon: "⚡", text: "State Master Theorem with typical GATE recurrence examples", query: "State the Master Theorem and solve typical GATE recurrence relation examples." },
        { icon: "📈", text: "Compare Dijkstra vs Bellman-Ford Shortest Path", query: "Compare Time Complexity and applicability of Dijkstra's and Bellman-Ford algorithms." },
      ],
      "Data Structures & Algorithms": [
        { icon: "📊", text: "Compare Greedy Algorithms vs Dynamic Programming", query: "Compare Greedy Algorithms and Dynamic Programming in detail with a comparison table for GATE CSE." },
        { icon: "🌳", text: "Explain AVL Tree rotations with balance factor example", query: "Explain AVL Tree rotations (LL, RR, LR, RL) with an example for GATE CSE." },
        { icon: "⚡", text: "State Master Theorem with typical GATE recurrence examples", query: "State the Master Theorem and solve typical GATE recurrence relation examples." },
        { icon: "📈", text: "Compare Dijkstra vs Bellman-Ford Shortest Path", query: "Compare Time Complexity and applicability of Dijkstra's and Bellman-Ford algorithms." },
      ],
      "DBMS": [
        { icon: "📋", text: "Compare Normal Forms (1NF, 2NF, 3NF, BCNF)", query: "Compare 1NF, 2NF, 3NF, and BCNF with definitions, lossless decomposition, and dependency preservation." },
        { icon: "🔀", text: "Explain Conflict Serializability using Precedence Graph", query: "Explain Conflict Serializability and View Serializability in DBMS with precedence graph examples." },
        { icon: "🌲", text: "Calculate order and height of a B+ Tree", query: "How to calculate order, maximum keys, and height of a B+ Tree for GATE DBMS?" },
        { icon: "🛡️", text: "Explain ACID properties and transaction states", query: "Explain ACID properties and transaction state transition diagram for GATE CSE." },
      ],
      "Computer Networks": [
        { icon: "🌐", text: "Compare TCP and UDP header fields and differences", query: "Compare TCP and UDP header structures, features, and connection semantics for GATE CSE with a table." },
        { icon: "🚦", text: "Explain TCP Slow Start & Congestion Avoidance", query: "Explain TCP Slow Start, Congestion Avoidance, Fast Retransmit, and Fast Recovery in detail." },
        { icon: "🔢", text: "Calculate IPv4 CIDR subnetting & mask lengths", query: "Explain CIDR subnet mask calculations and longest prefix matching with an example." },
        { icon: "⏱️", text: "Calculate Stop-and-Wait and Sliding Window efficiency", query: "Explain Stop-and-Wait, Go-Back-N, and Selective Repeat protocol efficiency formulas with an example." },
      ],
      "COA": [
        { icon: "💻", text: "Compare Cache Mapping: Direct vs Set-Associative", query: "Compare Direct Mapped, Set-Associative, and Fully Associative Cache tag/index bits." },
        { icon: "⚡", text: "Explain 5-stage Pipelining and Hazard handling", query: "Explain Structural, Data (RAW/WAR/WAW), and Control Hazards in COA pipelining." },
        { icon: "🔢", text: "IEEE 754 Floating Point Representation", query: "Explain Single Precision and Double Precision IEEE 754 Floating Point representation with examples." },
        { icon: "🔌", text: "Compare Memory Mapped I/O vs Isolated I/O", query: "Compare Memory Mapped I/O and Isolated I/O in Computer Organization." },
      ],
      "TOC": [
        { icon: "🔄", text: "Closure properties of Formal Languages", query: "Summarize closure properties of Regular, CFL, Decidable, and RE languages in a table." },
        { icon: "📐", text: "Pumping Lemma for Regular Languages", query: "Explain Pumping Lemma for Regular Languages and how to prove a language is non-regular." },
        { icon: "🎯", text: "Compare DFA, NFA, PDA, and Turing Machine", query: "Compare computational power and memory of Finite Automata, Pushdown Automata, and Turing Machines." },
        { icon: "❓", text: "Decidability problems summary for GATE", query: "Summarize the Decidability table (Emptiness, Finiteness, Equivalence) across language classes." },
      ],
      "Compiler Design": [
        { icon: "🔍", text: "Compare LL(1), SLR(1), LALR(1), and CLR(1) parsers", query: "Compare power, conflict types, and table sizes of LL(1), SLR(1), LALR(1), and CLR(1) parsers in a table." },
        { icon: "🌳", text: "Syntax Directed Translation (SDT) & Attributes", query: "Compare S-attributed and L-attributed SDT definitions with evaluation orders." },
        { icon: "⚙️", text: "Intermediate Code Generation (3-Address Code)", query: "Explain Three-Address Code, Quadruples, Triples, and Indirect Triples in Compiler Design." },
        { icon: "🚀", text: "Code Optimization Techniques (Loop & Peephole)", query: "Explain Common Subexpression Elimination, Dead Code Elimination, and Loop Unrolling." },
      ],
      "Digital Logic": [
        { icon: "⚡", text: "Setup time, hold time, and max clock frequency", query: "Explain setup time, hold time, clock jitter, and maximum clock frequency calculation." },
        { icon: "🗺️", text: "K-Map minimization with don't care conditions", query: "Explain K-Map minimization rules, prime implicants, and essential prime implicants." },
        { icon: "🔄", text: "Design Synchronous and Asynchronous Counters", query: "Compare Synchronous and Asynchronous (Ripple) Counters with MOD number calculations." },
        { icon: "🔢", text: "Multiplexers and Boolean function implementation", query: "How to implement arbitrary boolean functions using 4:1 and 8:1 Multiplexers." },
      ],
    };

    const chips = subjectSuggestions[subject] || [
      { icon: "📖", text: `Ask any ${subject} concept`, query: `Explain key concepts and high-weightage topics in ${subject} for GATE CSE.` },
      { icon: "📊", text: `Compare key algorithms/approaches in ${subject}`, query: `Compare the primary algorithms or paradigms in ${subject} with a comparison table.` },
      { icon: "💡", text: `GATE CSE PYQ numerical in ${subject}`, query: `Give a standard GATE CSE numerical problem with step-by-step solution in ${subject}.` },
      { icon: "📝", text: `Revision summary for ${subject}`, query: `Provide a quick high-yield revision summary of important formulas and concepts in ${subject}.` },
    ];

    const chipsHtml = chips
      .map(
        (chip) => `
        <button type="button" class="suggestion-chip" data-query="${escapeHtml(chip.query)}">
          <span class="chip-icon" aria-hidden="true">${chip.icon}</span>
          <span class="chip-text">${escapeHtml(chip.text)}</span>
        </button>
      `
      )
      .join("");

    return `
      <div class="chat-empty-state">
        <div class="empty-state-badge">
          <span aria-hidden="true">🎯</span>
          <span>GATE CSE 2026 Tutor &bull; ${escapeHtml(subject)}</span>
        </div>
        <h2 class="empty-state-title">How can I help with your GATE preparation?</h2>
        <p class="empty-state-desc">
          Ask conceptual doubts, algorithm comparisons, PYQ numericals, or formula derivations grounded directly in your indexed notes (${escapeHtml(state.materialScope)}).
        </p>
        <div class="empty-state-chips-title">Suggested questions for ${escapeHtml(subject)}:</div>
        <div class="empty-state-chips">
          ${chipsHtml}
        </div>
      </div>
    `;
  }

  function renderChatMessages() {
    const container = document.getElementById("chatMessages");
    if (!container) return;

    if (state.messages.length === 0) {
      if (state.isSending) {
        container.innerHTML = `
          <div class="msg-row assistant" id="chatLoadingIndicator">
            <div class="msg-avatar" aria-hidden="true">${getBotAvatarSvg()}</div>
            <div class="ai-loading-card">
              <div class="typing-dots" aria-hidden="true">
                <span></span><span></span><span></span>
              </div>
              <span>Searching <strong>${escapeHtml(state.selectedSubject)}</strong> material &amp; generating GATE explanation...</span>
            </div>
          </div>
        `;
      } else {
        container.innerHTML = renderEmptyChatState();
      }
      updateBookmarkBadge();
      return;
    }

    const html = state.messages
      .map((msg) => {
        if (msg.role === "user") {
          return `
            <div class="msg-row user" data-msg-id="${escapeHtml(msg.id)}">
              <div class="user-bubble">
                <div class="user-bubble-text">${escapeHtml(msg.content)}</div>
                <div class="user-bubble-time">${escapeHtml(msg.timestamp || "")}</div>
              </div>
              <div class="msg-avatar" aria-hidden="true">${getUserAvatarSvg()}</div>
            </div>
          `;
        }

        if (msg.isError) {
          return `
            <div class="msg-row assistant" data-msg-id="${escapeHtml(msg.id)}">
              <div class="msg-avatar" aria-hidden="true">${getBotAvatarSvg()}</div>
              <div class="ai-message-wrapper">
                <div class="ai-error-card" role="alert">
                  <strong>⚠️ Could not complete request</strong>
                  <div>${escapeHtml(msg.errorText)}</div>
                  <div class="ai-error-actions">
                    ${
                      msg.promptText
                        ? `<button type="button" class="secondary-sm-btn" data-retry-prompt="${escapeHtml(msg.promptText)}">🔄 Try Again</button>`
                        : ""
                    }
                    <button type="button" class="secondary-sm-btn" data-open-view="settings">⚙️ View setup instructions</button>
                  </div>
                </div>
              </div>
            </div>
          `;
        }

        const isBookmarked = state.bookmarks.some((b) => b.id === msg.id);
        const reaction = state.reactions[msg.id] || null;

        const cardInnerHtml = `
            <div class="ai-card">
              <div class="ai-markdown-body">${renderSafeMarkdown(msg.content)}</div>
              ${
                msg.sources
                  ? `<div class="ai-sources-badge"><strong>📚 Sources:</strong> <span>${escapeHtml(msg.sources)}</span></div>`
                  : ""
              }
            </div>
          `;

        return `
          <div class="msg-row assistant" data-msg-id="${escapeHtml(msg.id)}">
            <div class="msg-avatar" aria-hidden="true">${getBotAvatarSvg()}</div>
            <div class="ai-message-wrapper">
              ${cardInnerHtml}
              <div class="ai-msg-footer">
                <span class="ai-msg-time">${escapeHtml(msg.timestamp || "")}</span>
                <div class="ai-msg-actions" role="group" aria-label="Answer actions">
                  <button type="button" class="msg-action-btn" data-action="copy" data-msg-id="${escapeHtml(msg.id)}" title="Copy response" aria-label="Copy response">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                    </svg>
                  </button>
                  <button type="button" class="msg-action-btn ${reaction === "like" ? "active" : ""}" data-action="like" data-msg-id="${escapeHtml(msg.id)}" title="Helpful answer" aria-label="Like response">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path>
                    </svg>
                  </button>
                  <button type="button" class="msg-action-btn ${reaction === "dislike" ? "active" : ""}" data-action="dislike" data-msg-id="${escapeHtml(msg.id)}" title="Not helpful" aria-label="Dislike response">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"></path>
                    </svg>
                  </button>
                  <button type="button" class="msg-action-btn ${isBookmarked ? "active" : ""}" data-action="bookmark" data-msg-id="${escapeHtml(msg.id)}" title="${isBookmarked ? "Remove bookmark" : "Bookmark answer"}" aria-label="Bookmark response">
                    <svg viewBox="0 0 24 24" fill="${isBookmarked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
                    </svg>
                  </button>
                  <button type="button" class="msg-action-btn" data-action="regenerate" data-msg-id="${escapeHtml(msg.id)}" title="Regenerate answer via backend" aria-label="Regenerate response">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="18" cy="5" r="3"></circle>
                      <circle cx="6" cy="12" r="3"></circle>
                      <circle cx="18" cy="19" r="3"></circle>
                      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
                      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const loadingHtml = state.isSending
      ? `
        <div class="msg-row assistant" id="chatLoadingIndicator">
          <div class="msg-avatar" aria-hidden="true">${getBotAvatarSvg()}</div>
          <div class="ai-loading-card">
            <div class="typing-dots" aria-hidden="true">
              <span></span><span></span><span></span>
            </div>
            <span>Searching <strong>${escapeHtml(state.selectedSubject)}</strong> material &amp; generating GATE explanation...</span>
          </div>
        </div>
      `
      : "";

    container.innerHTML = html + loadingHtml;
    container.scrollTop = container.scrollHeight;
    updateBookmarkBadge();
  }

  // ==================== SEND QUESTION TO BACKEND (/chat) ====================
  async function sendQuestionToBackend(questionText) {
    const trimmed = String(questionText || "").trim();
    if (!trimmed || state.isSending) return;

    // Switch to Chat view if not already active
    if (state.currentView !== "chat") {
      switchView("chat");
    }

    const userMsg = {
      id: "msg-u-" + Date.now(),
      role: "user",
      content: trimmed,
      timestamp: getCurrentTimeFormatted(),
      subject: state.selectedSubject,
    };

    state.messages.push(userMsg);
    state.isSending = true;

    const chatInput = document.getElementById("chatInput");
    const sendBtn = document.getElementById("sendBtn");
    if (chatInput) {
      chatInput.value = "";
      chatInput.style.height = "auto";
    }
    if (sendBtn) sendBtn.disabled = true;

    renderChatMessages();

    try {
      const response = await fetch(`${API_BASE}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: trimmed,
          subject: state.selectedSubject,
          material_scope: state.materialScope,
          answer_style: state.answerStyle,
        }),
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_jsonErr) {
        throw new Error(`Server returned HTTP ${response.status} with non-JSON response.`);
      }

      if (!response.ok || payload.error) {
        throw new Error(payload.error || payload.detail || `Request failed with status ${response.status}.`);
      }

      const aiMsg = {
        id: "msg-ai-" + Date.now(),
        role: "assistant",
        content: payload.answer || "",
        plainText: payload.answer || "",
        sources: payload.sources || "",
        promptText: trimmed,
        subject: state.selectedSubject,
        timestamp: getCurrentTimeFormatted(),
      };

      state.messages.push(aiMsg);
      upsertCurrentConversation(trimmed);
    } catch (err) {
      // Never fabricate AI responses when an API call fails
      state.messages.push({
        id: "msg-err-" + Date.now(),
        role: "assistant",
        isError: true,
        errorText:
          err.message ||
          "Could not reach the SmartGATE backend (/chat). Verify the backend server is running and GROQ_API_KEY is configured in the project .env file.",
        promptText: trimmed,
        timestamp: getCurrentTimeFormatted(),
      });
    } finally {
      state.isSending = false;
      renderChatMessages();
      updateSendButtonState();
    }
  }

  function upsertCurrentConversation(latestPrompt) {
    const title = latestPrompt.length > 36 ? latestPrompt.slice(0, 36) + "..." : latestPrompt;
    const existingIndex = state.conversations.findIndex((c) => c.id === state.activeConversationId && !c.isDemo);
    const entry = {
      id: existingIndex >= 0 ? state.activeConversationId : "conv-" + Date.now(),
      title,
      timestamp: getCurrentTimeFormatted(),
      subject: state.selectedSubject,
      isDemo: false,
      messages: [...state.messages],
    };
    state.activeConversationId = entry.id;
    if (existingIndex >= 0) {
      state.conversations[existingIndex] = entry;
    } else {
      state.conversations.unshift(entry);
    }
    saveStoredJson("smartgate_conversations", state.conversations.slice(0, 15));
    renderRecentConversations();
  }

  // ==================== RECENT CONVERSATIONS ====================
  function renderRecentConversations() {
    const listEl = document.getElementById("recentChatsList");
    if (!listEl) return;

    const items = state.conversations.slice(0, 5);
    listEl.innerHTML = items
      .map(
        (conv) => `
        <li>
          <button type="button" class="recent-chat-item" data-conv-id="${escapeHtml(conv.id)}">
            <svg class="recent-chat-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
            </svg>
            <span class="recent-chat-title">${escapeHtml(conv.title)}</span>
            <span class="recent-chat-time">${escapeHtml(conv.timestamp)}</span>
          </button>
        </li>
      `
      )
      .join("");
  }

  // ==================== NAVIGATION & VIEW SWITCHING ====================
  function switchView(viewName) {
    state.currentView = viewName;

    document.querySelectorAll(".workspace-view").forEach((viewEl) => {
      const isMatch = viewEl.id === `view-${viewName}`;
      viewEl.hidden = !isMatch;
      viewEl.classList.toggle("active", isMatch);
    });

    document.querySelectorAll(".sidebar-nav > .nav-item[data-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-view") === viewName);
    });

    // Close mobile sidebar if open
    closeMobileSidebar();

    if (viewName === "practice") {
      renderPracticeView();
    } else if (viewName === "mock-tests") {
      renderMockTestsDefaultState();
    } else if (viewName === "study-material") {
      loadAndRenderStudyMaterials();
    } else if (viewName === "analytics") {
      renderAnalyticsView();
    } else if (viewName === "weak-topics") {
      renderWeakTopicsView();
    } else if (viewName === "bookmarks") {
      renderBookmarksView();
    } else if (viewName === "settings") {
      syncSettingsForm();
    }
  }

  function selectSubject(subjectName, shouldSwitchToChat = true) {
    state.selectedSubject = subjectName;

    const chatSubSelect = document.getElementById("chatSubjectSelect");
    if (chatSubSelect) {
      // Ensure option exists or select matching
      const hasOption = Array.from(chatSubSelect.options).some((opt) => opt.value === subjectName);
      if (hasOption) chatSubSelect.value = subjectName;
    }

    document.querySelectorAll(".subject-subitem").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-subject") === subjectName);
    });

    document.querySelectorAll(".subject-tile").forEach((tile) => {
      tile.classList.toggle("active", tile.getAttribute("data-subject-tile") === subjectName);
    });

    if (shouldSwitchToChat) {
      switchView("chat");
      const input = document.getElementById("chatInput");
      if (input) {
        input.placeholder = `Ask your ${subjectName} question for GATE CSE...`;
        input.focus();
      }
      if (state.messages.length === 0) {
        renderChatMessages();
      }
      showToast(`Subject set to ${subjectName}`);
    } else if (state.messages.length === 0) {
      renderChatMessages();
    }
  }

  // ==================== BOOKMARKS & PROGRESS ====================
  function updateBookmarkBadge() {
    const badge = document.getElementById("bookmarkCountBadge");
    if (!badge) return;
    const count = state.bookmarks.length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }

  function renderBookmarksView() {
    const container = document.getElementById("bookmarksListContainer");
    if (!container) return;

    if (state.bookmarks.length === 0) {
      container.innerHTML = `
        <div class="metric-box-card">
          <h4>No bookmarked explanations yet</h4>
          <p class="feature-desc">Click the bookmark ribbon icon below any SmartGATE Assistant answer to save important formulas, Coffman conditions, or explanations here.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = state.bookmarks
      .map(
        (b) => `
        <div class="bookmark-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span class="mat-badge notes">${escapeHtml(b.subject || "GATE CSE")}</span>
            <div style="display:flex;gap:8px;align-items:center;">
              <small style="color:var(--text-muted)">${escapeHtml(b.timestamp || "")}</small>
              <button type="button" class="secondary-sm-btn" data-remove-bookmark="${escapeHtml(b.id)}">Remove</button>
            </div>
          </div>
          ${b.promptText ? `<p style="font-weight:700;margin-bottom:6px;">Q: ${escapeHtml(b.promptText)}</p>` : ""}
          <div class="ai-markdown-body">${renderSafeMarkdown(b.text)}</div>
        </div>
      `
      )
      .join("");
  }

  function updateProgressDashboardCard() {
    const s = state.sessionStats;
    const totalAttempted = s.baseQuestions + s.sessionAttempted;
    const baseCorrect = Math.round((s.baseAccuracy / 100) * s.baseQuestions);
    const totalCorrect = baseCorrect + s.sessionCorrect;
    const accuracy = totalAttempted > 0 ? Math.round((totalCorrect / totalAttempted) * 100) : s.baseAccuracy;
    const totalTests = s.baseMockTests + s.sessionMockTests;

    const accEl = document.getElementById("progressAccuracyValue");
    const qEl = document.getElementById("progressQuestionsValue");
    const tEl = document.getElementById("progressTestsValue");
    const hEl = document.getElementById("progressHoursValue");
    const arcEl = document.getElementById("accuracyDonutArc");

    if (accEl) accEl.textContent = `${accuracy}%`;
    if (qEl) qEl.textContent = String(totalAttempted);
    if (tEl) tEl.textContent = String(totalTests);
    if (hEl) hEl.textContent = `${s.baseStudyHours} hrs`;

    if (arcEl) {
      const circumference = 2 * Math.PI * 38; // ~238.76
      const filled = (accuracy / 100) * circumference;
      arcEl.setAttribute("stroke-dasharray", `${filled.toFixed(1)} ${circumference.toFixed(2)}`);
    }
  }

  // ==================== PRACTICE QUESTIONS & MOCK TESTS (CONNECTED TO BACKEND) ====================
  function renderPracticeView() {
    const container = document.getElementById("practiceContainer");
    if (!container || container.children.length > 0) return;

    container.innerHTML = `
      <div class="metric-box-card">
        <h4>Ready to Practice GATE CSE Questions</h4>
        <p class="feature-desc" style="margin-bottom:12px;">
          Select a subject above and click <strong>Generate 5 Practice MCQs (AI + RAG)</strong> to generate fresh GATE-level questions grounded in your local ChromaDB study material, or pick a high-yield topic prompt below to solve with the AI tutor:
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${SEARCHABLE_TOPICS.slice(0, 6)
            .map(
              (t) =>
                `<button type="button" class="related-q-chip" data-ask-question="${escapeHtml(t.query)}">💡 ${escapeHtml(
                  t.title
                )} (${escapeHtml(t.subject)})</button>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  async function generateMcqsIntoContainer(subject, materialScope, count, targetContainerId) {
    const container = document.getElementById(targetContainerId);
    if (!container) return;

    container.innerHTML = `
      <div class="ai-loading-card" style="width:100%;">
        <div class="typing-dots"><span></span><span></span><span></span></div>
        <span>Preparing a ${count}-question GATE CSE test from <strong>${escapeHtml(subject)}</strong> (${escapeHtml(
      materialScope
    )})...</span>
      </div>
    `;

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 180000);

    try {
      const res = await fetch(`${API_BASE}/api/mock-test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject,
          material_scope: materialScope,
          count: Number(count),
        }),
        signal: controller.signal,
      });

      let data;
      try {
        data = await res.json();
      } catch (_jsonErr) {
        throw new Error(`Mock test server returned HTTP ${res.status} with a non-JSON response.`);
      }
      if (!res.ok || data.error) {
        throw new Error(data.error || "Could not generate questions.");
      }

      renderInteractiveQuiz(container, data, subject);
    } catch (err) {
      const message = err.name === "AbortError"
        ? "Mock-test generation exceeded 3 minutes. Please retry or reduce the question count."
        : err.message;
      container.innerHTML = `
        <div class="ai-error-card" role="alert">
          <strong>⚠️ Could not generate mock test</strong>
          <div>${escapeHtml(message)}</div>
          <div class="ai-error-actions">
            <button type="button" class="secondary-sm-btn" data-open-view="settings">⚙️ Check Groq setup instructions</button>
          </div>
        </div>
      `;
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  function renderInteractiveQuiz(container, testData, subject) {
    const questions = testData.questions || [];
    const testId = testData.id || "test-" + Date.now();

    const qCardsHtml = questions
      .map((q, idx) => {
        const qNum = idx + 1;
        const opts = q.options || {};
        return `
          <div class="mock-question-card" data-q-index="${idx}">
            <div class="mock-q-title">${qNum}. ${escapeHtml(q.question)}</div>
            <div class="mock-options-list">
              ${["A", "B", "C", "D"]
                .map(
                  (letter) => `
                  <label class="mock-option-label">
                    <input type="radio" name="quiz_${escapeHtml(testId)}_${idx}" value="${letter}" />
                    <span><strong>${letter}.</strong> ${escapeHtml(opts[letter] || "")}</span>
                  </label>
                `
                )
                .join("")}
            </div>
            <div class="mock-explanation-slot" id="exp_${escapeHtml(testId)}_${idx}" hidden></div>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <form id="form_${escapeHtml(testId)}">
        ${qCardsHtml}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px;flex-wrap:wrap;">
          <button type="submit" class="primary-btn">Submit Answers &amp; View Explanations</button>
          ${
            testData.sources
              ? `<span style="font-size:12px;color:var(--text-muted);">📚 Test material: ${escapeHtml(testData.sources)}</span>`
              : ""
          }
        </div>
        <div id="score_${escapeHtml(testId)}" style="margin-top:16px;"></div>
      </form>
    `;

    const formEl = document.getElementById(`form_${testId}`);
    if (formEl) {
      formEl.addEventListener("submit", function (e) {
        e.preventDefault();
        let score = 0;
        questions.forEach((q, idx) => {
          const selectedInput = formEl.querySelector(`input[name="quiz_${testId}_${idx}"]:checked`);
          const selected = selectedInput ? selectedInput.value : null;
          const correct = q.answer;
          const expSlot = document.getElementById(`exp_${testId}_${idx}`);

          if (selected === correct) {
            score += 1;
            if (expSlot) {
              expSlot.hidden = false;
              expSlot.className = "mock-explanation-box correct";
              expSlot.innerHTML = `<strong>✅ Correct (${escapeHtml(correct)}. ${escapeHtml(
                q.options[correct]
              )})</strong><p style="margin-top:4px;">${escapeHtml(q.explanation)}</p>`;
            }
          } else {
            if (expSlot) {
              expSlot.hidden = false;
              expSlot.className = "mock-explanation-box incorrect";
              expSlot.innerHTML = `<strong>❌ Your answer: ${escapeHtml(
                selected || "Not answered"
              )} &mdash; Correct answer: ${escapeHtml(correct)}. ${escapeHtml(
                q.options[correct]
              )}</strong><p style="margin-top:4px;">${escapeHtml(q.explanation)}</p>`;
            }
            // Track missed question in session weak topics
            state.sessionStats.weakTopics.unshift({
              subject,
              question: q.question,
              explanation: q.explanation,
            });
          }
        });

        state.sessionStats.sessionAttempted += questions.length;
        state.sessionStats.sessionCorrect += score;
        state.sessionStats.sessionMockTests += 1;
        saveStoredJson("smartgate_session_stats", state.sessionStats);
        updateProgressDashboardCard();

        const scoreBox = document.getElementById(`score_${testId}`);
        if (scoreBox) {
          scoreBox.innerHTML = `
            <div class="metric-box-card">
              <h4>Mock Test Score: ${score} / ${questions.length} (${Math.round((score / questions.length) * 100)}%)</h4>
              <p class="feature-desc">Your session progress card on the right dashboard has been updated.</p>
            </div>
          `;
        }
      });
    }
  }

  function renderMockTestsDefaultState() {
    const workspace = document.getElementById("mockTestWorkspace");
    if (!workspace || workspace.children.length > 0) return;
    workspace.innerHTML = `
      <div class="metric-box-card">
        <h4>Select your subject and question count above</h4>
        <p class="feature-desc">
          Click <strong>Generate Mock Test</strong> to retrieve 10 relevant document chunks from ChromaDB (<code>chroma_db_subjects</code>) and synthesize original GATE-level multiple-choice questions with full explanations.
        </p>
      </div>
    `;
  }

  // ==================== STUDY MATERIAL VIEW (/api/materials) ====================
  async function loadAndRenderStudyMaterials() {
    const grid = document.getElementById("studyMaterialsGrid");
    if (!grid) return;

    if (state.materials.length === 0) {
      grid.innerHTML = `<div class="ai-loading-card">Loading indexed PDFs from gate_notes/...</div>`;
      try {
        const res = await fetch(`${API_BASE}/api/materials`);
        const data = await res.json();
        state.materials = data.materials || [];
      } catch (_e) {
        state.materials = [];
      }
    }

    filterAndRenderMaterialsGrid();
  }

  function filterAndRenderMaterialsGrid() {
    const grid = document.getElementById("studyMaterialsGrid");
    if (!grid) return;

    const searchInput = document.getElementById("materialFilterInput");
    const query = (searchInput ? searchInput.value : "").trim().toLowerCase();

    const filtered = state.materials.filter((item) => {
      if (state.materialTypeFilter !== "all" && item.content_type !== state.materialTypeFilter) {
        return false;
      }
      if (query) {
        return (
          item.filename.toLowerCase().includes(query) ||
          item.subject.toLowerCase().includes(query)
        );
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="metric-box-card"><h4>No matching PDFs found</h4></div>`;
      return;
    }

    grid.innerHTML = filtered
      .map(
        (mat) => `
        <div class="material-item-card">
          <div>
            <span class="mat-badge ${escapeHtml(mat.content_type)}">${
          mat.content_type === "pyq" ? "PYQ PDF" : "Lecture Notes"
        }</span>
            <div class="mat-title">${escapeHtml(mat.filename)}</div>
            <div class="mat-subject">Subject: ${escapeHtml(mat.subject)}</div>
          </div>
          <div class="mat-actions">
            <a href="${API_BASE}${escapeHtml(mat.url)}" target="_blank" rel="noopener noreferrer" class="secondary-sm-btn" style="text-decoration:none;">📄 Open PDF</a>
            <button type="button" class="secondary-sm-btn" data-chat-subject="${escapeHtml(mat.subject)}">💬 Chat with Subject</button>
          </div>
        </div>
      `
      )
      .join("");
  }

  // ==================== ANALYTICS & WEAK TOPICS VIEWS ====================
  function renderAnalyticsView() {
    const grid = document.getElementById("analyticsSummaryGrid");
    if (!grid) return;

    const s = state.sessionStats;
    const sessAcc =
      s.sessionAttempted > 0 ? `${Math.round((s.sessionCorrect / s.sessionAttempted) * 100)}%` : "No session tests yet";

    grid.innerHTML = `
      <div class="metric-box-card">
        <h4>Live Browser Session Accuracy</h4>
        <div class="metric-big-num">${escapeHtml(sessAcc)}</div>
        <p class="feature-desc">${s.sessionCorrect} correct out of ${s.sessionAttempted} questions attempted this session.</p>
      </div>
      <div class="metric-box-card">
        <h4>Session Mock Tests Completed</h4>
        <div class="metric-big-num">${s.sessionMockTests}</div>
        <p class="feature-desc">Generated in real time from ChromaDB subject material.</p>
      </div>
      <div class="metric-box-card">
        <h4>Demo Baseline Accuracy <span class="demo-pill">Sample</span></h4>
        <div class="metric-big-num">${s.baseAccuracy}%</div>
        <p class="feature-desc">Sample dashboard benchmark (${s.baseQuestions} questions / ${s.baseMockTests} mock tests).</p>
      </div>
      <div class="metric-box-card">
        <h4>Indexed GATE CSE Corpus</h4>
        <div class="metric-big-num">11 Subjects</div>
        <p class="feature-desc">39 PDFs (Lecture Notes + Past Year Questions) indexed in <code>chroma_db_subjects</code>.</p>
      </div>
    `;
  }

  function renderWeakTopicsView() {
    const grid = document.getElementById("weakTopicsGrid");
    if (!grid) return;

    const missed = state.sessionStats.weakTopics || [];
    const recommended = [
      {
        subject: "Operating Systems",
        topic: "Deadlock Avoidance & Resource Allocation Graphs",
        prompt: "Explain how to detect deadlock in a Resource Allocation Graph with multiple instances using Banker's Algorithm.",
      },
      {
        subject: "DBMS",
        topic: "Lossless Join & Dependency Preserving Decomposition",
        prompt: "How to test whether a relational decomposition in DBMS is lossless-join and dependency-preserving?",
      },
      {
        subject: "COA",
        topic: "Cache Memory Tag/Index/Offset Calculation",
        prompt: "Give a step-by-step GATE numerical example on calculating Tag, Set, and Word Offset bits in k-way set associative cache.",
      },
      {
        subject: "TOC",
        topic: "Decidability & Rice's Theorem",
        prompt: "Explain Rice's Theorem and provide a table of decidable vs undecidable problems for Turing Machines.",
      },
    ];

    const missedHtml = missed
      .slice(0, 4)
      .map(
        (m) => `
        <div class="metric-box-card">
          <span class="mat-badge pyq">Missed in Session (${escapeHtml(m.subject)})</span>
          <h4 style="margin-top:8px;">${escapeHtml(m.question)}</h4>
          <p class="feature-desc" style="margin-bottom:10px;">${escapeHtml(m.explanation)}</p>
          <button type="button" class="secondary-sm-btn" data-ask-question="${escapeHtml(m.question)}">Ask SmartGATE to Explain</button>
        </div>
      `
      )
      .join("");

    const recHtml = recommended
      .map(
        (r) => `
        <div class="metric-box-card">
          <span class="mat-badge notes">High-Weightage Topic (${escapeHtml(r.subject)})</span>
          <h4 style="margin-top:8px;">${escapeHtml(r.topic)}</h4>
          <p class="feature-desc" style="margin-bottom:10px;">Recommended GATE CSE revision topic.</p>
          <button type="button" class="secondary-sm-btn" data-ask-question="${escapeHtml(r.prompt)}">Practice with AI Tutor</button>
        </div>
      `
      )
      .join("");

    grid.innerHTML = missedHtml + recHtml;
  }

  // ==================== BACKEND STATUS & SETTINGS ====================
  async function checkBackendStatus() {
    try {
      const res = await fetch(`${API_BASE}/api/status`);
      if (!res.ok) throw new Error("Status check failed");
      const data = await res.json();

      state.backendReady = true;
      state.hasProviderKey = Boolean(data.has_api_key);

      const statusTextEl = document.getElementById("backendStatusText");
      const badgeEl = document.getElementById("providerStatusBadge");

      if (statusTextEl) {
        statusTextEl.textContent = data.has_api_key ? "Online · Groq" : "Online · Configure Groq";
      }
      if (badgeEl) {
        badgeEl.textContent = data.has_api_key ? `Configured · ${data.selected_model}` : "Set GROQ_API_KEY in .env";
        badgeEl.className = "status-tag " + (data.has_api_key ? "ready" : "missing");
      }
    } catch (_err) {
      const statusTextEl = document.getElementById("backendStatusText");
      if (statusTextEl) statusTextEl.textContent = "Online";
    }
  }

  function syncSettingsForm() {
    const styleSelect = document.getElementById("settingsAnswerStyle");
    const scopeSelect = document.getElementById("settingsMaterialScope");
    if (styleSelect) styleSelect.value = state.answerStyle;
    if (scopeSelect) scopeSelect.value = state.materialScope;
  }

  // ==================== THEME TOGGLE ====================
  function applyTheme(theme) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    localStorage.setItem("smartgate_theme", state.theme);
  }

  function toggleTheme() {
    applyTheme(state.theme === "dark" ? "light" : "dark");
    showToast(`Switched to ${state.theme === "dark" ? "Dark" : "Light"} theme`);
  }

  // ==================== MOBILE DRAWER HELPERS ====================
  function openMobileSidebar() {
    const sb = document.getElementById("sidebar");
    const bd = document.getElementById("sidebarBackdrop");
    if (sb) sb.classList.add("open");
    if (bd) bd.classList.add("visible");
  }

  function closeMobileSidebar() {
    const sb = document.getElementById("sidebar");
    const bd = document.getElementById("sidebarBackdrop");
    if (sb) sb.classList.remove("open");
    if (bd) bd.classList.remove("visible");
  }

  function updateSendButtonState() {
    const chatInput = document.getElementById("chatInput");
    const sendBtn = document.getElementById("sendBtn");
    if (!chatInput || !sendBtn) return;
    sendBtn.disabled = state.isSending || chatInput.value.trim().length === 0;
  }

  // ==================== GLOBAL SEARCH BAR ====================
  function handleGlobalSearchInput(query) {
    const dropdown = document.getElementById("searchDropdown");
    if (!dropdown) return;
    const q = String(query || "").trim().toLowerCase();
    if (!q) {
      dropdown.hidden = true;
      return;
    }

    const matchedTopics = SEARCHABLE_TOPICS.filter(
      (t) => t.title.toLowerCase().includes(q) || t.subject.toLowerCase().includes(q)
    ).slice(0, 5);

    const matchedConvs = state.conversations
      .filter((c) => c.title.toLowerCase().includes(q))
      .slice(0, 3);

    const parts = [];
    parts.push(`
      <button type="button" class="search-result-item" data-search-ask="${escapeHtml(query.trim())}">
        <span>💬 Ask SmartGATE: <strong>&ldquo;${escapeHtml(query.trim())}&rdquo;</strong></span>
        <small>Enter &crarr;</small>
      </button>
    `);

    if (matchedTopics.length > 0) {
      parts.push(`<div class="search-result-group-title">GATE CSE Topics</div>`);
      matchedTopics.forEach((t) => {
        parts.push(`
          <button type="button" class="search-result-item" data-search-topic="${escapeHtml(
            t.query
          )}" data-search-subject="${escapeHtml(t.subject)}">
            <span>📘 ${escapeHtml(t.title)}</span>
            <small>${escapeHtml(t.subject)}</small>
          </button>
        `);
      });
    }

    if (matchedConvs.length > 0) {
      parts.push(`<div class="search-result-group-title">Recent Conversations</div>`);
      matchedConvs.forEach((c) => {
        parts.push(`
          <button type="button" class="search-result-item" data-conv-id="${escapeHtml(c.id)}">
            <span>🕒 ${escapeHtml(c.title)}</span>
            <small>${escapeHtml(c.timestamp)}</small>
          </button>
        `);
      });
    }

    dropdown.innerHTML = parts.join("");
    dropdown.hidden = false;
  }

  // ==================== EVENT LISTENERS & INITIALIZATION ====================
  function bindEvents() {
    // Brand Home click
    const brandHomeBtn = document.getElementById("brandHomeBtn");
    if (brandHomeBtn) {
      brandHomeBtn.addEventListener("click", () => switchView("chat"));
    }

    // Sidebar Primary Navigation
    document.querySelectorAll(".sidebar-nav > .nav-item[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const view = btn.getAttribute("data-view");
        if (view) switchView(view);
      });
    });

    // Subject Wise Collapsible Toggle
    const subjectWiseToggle = document.getElementById("subjectWiseToggle");
    const subjectWiseGroup = document.getElementById("subjectWiseGroup");
    if (subjectWiseToggle && subjectWiseGroup) {
      subjectWiseToggle.addEventListener("click", () => {
        const collapsed = subjectWiseGroup.classList.toggle("collapsed");
        subjectWiseToggle.setAttribute("aria-expanded", String(!collapsed));
      });
    }

    // Sidebar Subject Wise items
    document.querySelectorAll(".subject-subitem").forEach((btn) => {
      btn.addEventListener("click", () => {
        const subj = btn.getAttribute("data-subject");
        if (subj) selectSubject(subj, true);
      });
    });

    // Right Dashboard Subject Tiles
    document.querySelectorAll(".subject-tile").forEach((tile) => {
      tile.addEventListener("click", () => {
        const subj = tile.getAttribute("data-subject-tile");
        if (subj) selectSubject(subj, true);
      });
    });

    // Right Dashboard Quick Actions
    document.querySelectorAll(".quick-action-tile").forEach((tile) => {
      tile.addEventListener("click", () => {
        const action = tile.getAttribute("data-quick-action");
        if (action === "explain") {
          switchView("chat");
          const input = document.getElementById("chatInput");
          if (input) {
            input.value = `Explain a key concept in ${state.selectedSubject} for GATE CSE with an example.`;
            updateSendButtonState();
            input.focus();
          }
        } else if (action === "questions") {
          switchView("practice");
        } else if (action === "mock") {
          switchView("mock-tests");
        } else if (action === "analytics") {
          switchView("analytics");
        }
      });
    });

    // Generic [data-open-view] and [data-back-to-chat] buttons
    document.addEventListener("click", (e) => {
      const openViewBtn = e.target.closest("[data-open-view]");
      if (openViewBtn) {
        const v = openViewBtn.getAttribute("data-open-view");
        document.getElementById("attachmentPopover")?.setAttribute("hidden", "");
        if (v) switchView(v);
        return;
      }

      const backBtn = e.target.closest("[data-back-to-chat]");
      if (backBtn) {
        switchView("chat");
        return;
      }

      const navTargetBtn = e.target.closest("[data-nav-target]");
      if (navTargetBtn) {
        const v = navTargetBtn.getAttribute("data-nav-target");
        document.getElementById("profilePopover")?.setAttribute("hidden", "");
        if (v) switchView(v);
        return;
      }

      const askBtn = e.target.closest("[data-ask-question]");
      if (askBtn) {
        const q = askBtn.getAttribute("data-ask-question");
        if (q) sendQuestionToBackend(q);
        return;
      }

      const retryBtn = e.target.closest("[data-retry-prompt]");
      if (retryBtn) {
        const q = retryBtn.getAttribute("data-retry-prompt");
        if (q) sendQuestionToBackend(q);
        return;
      }

      const rqToggle = e.target.closest("[data-toggle-rq]");
      if (rqToggle) {
        const msgId = rqToggle.getAttribute("data-toggle-rq");
        const box = document.getElementById(`relatedQuestionsBox-${msgId}`);
        if (box) {
          const list = box.querySelector(".related-questions-list");
          const isOpen = box.classList.toggle("open");
          if (list) list.hidden = !isOpen;
        }
        return;
      }

      const chatSubjectBtn = e.target.closest("[data-chat-subject]");
      if (chatSubjectBtn) {
        const subj = chatSubjectBtn.getAttribute("data-chat-subject");
        if (subj) selectSubject(subj, true);
        return;
      }

      const removeBookmarkBtn = e.target.closest("[data-remove-bookmark]");
      if (removeBookmarkBtn) {
        const id = removeBookmarkBtn.getAttribute("data-remove-bookmark");
        state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
        saveStoredJson("smartgate_bookmarks", state.bookmarks);
        updateBookmarkBadge();
        renderBookmarksView();
        renderChatMessages();
        showToast("Bookmark removed");
        return;
      }

      // Conversation history item click
      const convBtn = e.target.closest("[data-conv-id]");
      if (convBtn) {
        const convId = convBtn.getAttribute("data-conv-id");
        const conv = state.conversations.find((c) => c.id === convId);
        document.getElementById("searchDropdown")?.setAttribute("hidden", "");
        if (conv) {
          state.activeConversationId = conv.id;
          if (conv.subject) selectSubject(conv.subject, false);
          if (conv.messages && conv.messages.length > 0) {
            state.messages = [...conv.messages];
            switchView("chat");
            renderChatMessages();
          } else if (conv.promptOnSelect) {
            state.messages = [];
            switchView("chat");
            sendQuestionToBackend(conv.promptOnSelect);
          }
        }
        return;
      }

      // Search dropdown topic / ask clicks
      const searchAsk = e.target.closest("[data-search-ask]");
      if (searchAsk) {
        const q = searchAsk.getAttribute("data-search-ask");
        document.getElementById("searchDropdown")?.setAttribute("hidden", "");
        if (q) sendQuestionToBackend(q);
        return;
      }

      const searchTopic = e.target.closest("[data-search-topic]");
      if (searchTopic) {
        const q = searchTopic.getAttribute("data-search-topic");
        const subj = searchTopic.getAttribute("data-search-subject");
        document.getElementById("searchDropdown")?.setAttribute("hidden", "");
        if (subj) selectSubject(subj, false);
        if (q) sendQuestionToBackend(q);
        return;
      }

      // Chat Message Action Controls (Copy, Like, Dislike, Bookmark, Regenerate)
      const msgActionBtn = e.target.closest(".msg-action-btn[data-action]");
      if (msgActionBtn) {
        const action = msgActionBtn.getAttribute("data-action");
        const msgId = msgActionBtn.getAttribute("data-msg-id");
        const msg = state.messages.find((m) => m.id === msgId);
        if (!msg) return;

        if (action === "copy") {
          const textToCopy = msg.plainText || msg.content || "";
          navigator.clipboard?.writeText(textToCopy);
          showToast("Copied explanation to clipboard");
        } else if (action === "like") {
          state.reactions[msgId] = state.reactions[msgId] === "like" ? null : "like";
          saveStoredJson("smartgate_reactions", state.reactions);
          renderChatMessages();
          if (state.reactions[msgId] === "like") showToast("Marked as helpful 👍");
        } else if (action === "dislike") {
          state.reactions[msgId] = state.reactions[msgId] === "dislike" ? null : "dislike";
          saveStoredJson("smartgate_reactions", state.reactions);
          renderChatMessages();
          if (state.reactions[msgId] === "dislike") showToast("Feedback recorded");
        } else if (action === "bookmark") {
          const idx = state.bookmarks.findIndex((b) => b.id === msgId);
          if (idx >= 0) {
            state.bookmarks.splice(idx, 1);
            showToast("Removed from Bookmarks");
          } else {
            state.bookmarks.unshift({
              id: msgId,
              subject: msg.subject || state.selectedSubject,
              promptText: msg.promptText || "",
              text: msg.plainText || msg.content || "",
              timestamp: msg.timestamp || getCurrentTimeFormatted(),
            });
            showToast("Saved to Bookmarks 🔖");
          }
          saveStoredJson("smartgate_bookmarks", state.bookmarks);
          renderChatMessages();
        } else if (action === "regenerate") {
          const promptToRegen = msg.promptText || msg.content || "";
          if (promptToRegen) {
            sendQuestionToBackend(promptToRegen);
          }
        }
      }
    });

    // Suggestion Chips Click
    document.addEventListener("click", (e) => {
      const chip = e.target.closest(".suggestion-chip");
      if (chip) {
        const query = chip.getAttribute("data-query");
        if (query) {
          sendQuestionToBackend(query);
        }
      }
    });

    // Chat Subject & Scope dropdowns
    const chatSubjectSelect = document.getElementById("chatSubjectSelect");
    if (chatSubjectSelect) {
      chatSubjectSelect.addEventListener("change", () => {
        selectSubject(chatSubjectSelect.value, false);
      });
    }

    const chatScopeSelect = document.getElementById("chatScopeSelect");
    if (chatScopeSelect) {
      chatScopeSelect.addEventListener("change", () => {
        state.materialScope = chatScopeSelect.value;
      });
    }

    // New Chat Button
    const newChatBtn = document.getElementById("newChatBtn");
    if (newChatBtn) {
      newChatBtn.addEventListener("click", () => {
        state.activeConversationId = "conv-" + Date.now();
        state.messages = [];
        renderChatMessages();
        const chatInput = document.getElementById("chatInput");
        if (chatInput) {
          chatInput.value = "";
          chatInput.style.height = "auto";
          chatInput.focus();
        }
        showToast("Started a new conversation");
      });
    }

    // Chat Input Form & Keyboard Handling (Enter to send, Shift+Enter for newline)
    const chatInput = document.getElementById("chatInput");
    const chatForm = document.getElementById("chatForm");

    if (chatInput) {
      chatInput.addEventListener("input", () => {
        chatInput.style.height = "auto";
        chatInput.style.height = Math.min(chatInput.scrollHeight, 110) + "px";
        updateSendButtonState();
      });

      chatInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (!state.isSending && chatInput.value.trim()) {
            sendQuestionToBackend(chatInput.value);
          }
        }
      });
    }

    if (chatForm) {
      chatForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (chatInput && chatInput.value.trim()) {
          sendQuestionToBackend(chatInput.value);
        }
      });
    }

    // Attachment Popover Toggle
    const attachBtn = document.getElementById("attachBtn");
    const attachmentPopover = document.getElementById("attachmentPopover");
    const closeAttachmentPopoverBtn = document.getElementById("closeAttachmentPopoverBtn");

    if (attachBtn && attachmentPopover) {
      attachBtn.addEventListener("click", () => {
        attachmentPopover.hidden = !attachmentPopover.hidden;
      });
    }
    if (closeAttachmentPopoverBtn && attachmentPopover) {
      closeAttachmentPopoverBtn.addEventListener("click", () => {
        attachmentPopover.hidden = true;
      });
    }

    // Theme Toggle Buttons
    document.getElementById("themeToggleBtn")?.addEventListener("click", toggleTheme);
    document.getElementById("settingsThemeToggleBtn")?.addEventListener("click", toggleTheme);

    // Notifications & Profile Popovers
    const notifBtn = document.getElementById("notificationBtn");
    const notifPopover = document.getElementById("notificationPopover");
    const profileBtn = document.getElementById("profileMenuBtn");
    const profilePopover = document.getElementById("profilePopover");

    if (notifBtn && notifPopover) {
      notifBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (profilePopover) profilePopover.hidden = true;
        notifPopover.hidden = !notifPopover.hidden;
      });
    }

    document.getElementById("markNotificationsReadBtn")?.addEventListener("click", () => {
      const badge = document.getElementById("notificationBadge");
      if (badge) badge.hidden = true;
      if (notifPopover) notifPopover.hidden = true;
      showToast("All notifications marked as read");
    });

    if (profileBtn && profilePopover) {
      profileBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (notifPopover) notifPopover.hidden = true;
        profilePopover.hidden = !profilePopover.hidden;
      });
    }

    document.getElementById("resetDemoChatBtn")?.addEventListener("click", () => {
      state.activeConversationId = "conv-" + Date.now();
      state.messages = [];
      if (profilePopover) profilePopover.hidden = true;
      switchView("chat");
      renderChatMessages();
      showToast("Conversation cleared");
    });

    // Global Search Input
    const globalSearchInput = document.getElementById("globalSearchInput");
    if (globalSearchInput) {
      globalSearchInput.addEventListener("input", () => {
        handleGlobalSearchInput(globalSearchInput.value);
      });
      globalSearchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && globalSearchInput.value.trim()) {
          e.preventDefault();
          document.getElementById("searchDropdown")?.setAttribute("hidden", "");
          sendQuestionToBackend(globalSearchInput.value.trim());
          globalSearchInput.value = "";
        }
      });
    }

    // Close popovers on outside click
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#searchContainer")) {
        document.getElementById("searchDropdown")?.setAttribute("hidden", "");
      }
      if (!e.target.closest(".dropdown-anchor")) {
        if (notifPopover) notifPopover.hidden = true;
        if (profilePopover) profilePopover.hidden = true;
      }
    });

    // Mobile Menu
    document.getElementById("mobileMenuBtn")?.addEventListener("click", openMobileSidebar);
    document.getElementById("sidebarBackdrop")?.addEventListener("click", closeMobileSidebar);

    // Practice & Mock Test Generation Buttons
    document.getElementById("generatePracticeBtn")?.addEventListener("click", () => {
      const subj = document.getElementById("practiceSubjectSelect")?.value || "Operating Systems";
      const scope = document.getElementById("practiceScopeSelect")?.value || "Notes + PYQs";
      generateMcqsIntoContainer(subj, scope, 5, "practiceContainer");
    });

    document.getElementById("startMockTestBtn")?.addEventListener("click", () => {
      const subj = document.getElementById("mockSubjectSelect")?.value || "Operating Systems";
      const scope = document.getElementById("mockScopeSelect")?.value || "Notes + PYQs";
      const count = document.getElementById("mockCountSelect")?.value || 5;
      generateMcqsIntoContainer(subj, scope, count, "mockTestWorkspace");
    });

    // Study Material Filters
    document.getElementById("materialFilterInput")?.addEventListener("input", filterAndRenderMaterialsGrid);
    document.querySelectorAll(".pill-btn[data-mat-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".pill-btn[data-mat-type]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.materialTypeFilter = btn.getAttribute("data-mat-type") || "all";
        filterAndRenderMaterialsGrid();
      });
    });

    // Settings Form Save
    const settingsForm = document.getElementById("settingsForm");
    if (settingsForm) {
      settingsForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const styleSelect = document.getElementById("settingsAnswerStyle");
        const scopeSelect = document.getElementById("settingsMaterialScope");
        const feedback = document.getElementById("settingsFeedback");

        state.answerStyle = styleSelect ? styleSelect.value : "Detailed";
        state.materialScope = scopeSelect ? scopeSelect.value : "Notes + PYQs";

        localStorage.setItem("smartgate_answer_style", state.answerStyle);
        localStorage.setItem("smartgate_material_scope", state.materialScope);

        const chatScopeSelect = document.getElementById("chatScopeSelect");
        if (chatScopeSelect) chatScopeSelect.value = state.materialScope;

        if (feedback) {
          feedback.style.color = "#15803d";
          feedback.textContent = "✅ Preferences saved in this browser.";
        }
        showToast("Preferences saved");
      });
    }

    document.getElementById("clearLocalDataBtn")?.addEventListener("click", () => {
      localStorage.removeItem("smartgate_conversations");
      state.conversations = [...DEMO_CONVERSATIONS];
      state.activeConversationId = "conv-" + Date.now();
      state.messages = [];
      renderRecentConversations();
      renderChatMessages();
      showToast("Conversation history cleared");
    });

    document.getElementById("viewAllConversationsBtn")?.addEventListener("click", () => {
      switchView("chat");
      showToast(`Showing ${state.conversations.length} conversations`);
    });
  }

  // ==================== BOOTSTRAP ====================
  function init() {
    applyTheme(state.theme);
    state.conversations = sanitizeStoredConversations(state.conversations);
    state.messages = [];
    state.activeConversationId = "conv-" + Date.now();
    renderChatMessages();
    renderRecentConversations();
    updateProgressDashboardCard();
    bindEvents();
    checkBackendStatus();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
