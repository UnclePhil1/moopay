/** A small language picker: a pill that opens a card of choices. One component for the chat page, its styles live in the pages (their security policy does not allow styles added from script). */
export interface LangOption { value: string; label: string; short: string }
export interface LangMenu { set(value: string): void; get(): string }

const GLOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 3.9 5.7 3.9 9s-1.3 6.3-3.9 9c-2.6-2.7-3.9-5.7-3.9-9S9.4 5.7 12 3z"/></svg>';
const CHEV = '<svg class="lm-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const TICK = '<svg class="lm-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

export function mountLangMenu(host: HTMLElement, options: LangOption[], initial: string, onChange: (value: string) => void, label = "Language"): LangMenu {
  let value = options.some((o) => o.value === initial) ? initial : options[0]!.value;
  let act = 0;
  host.classList.add("lm");
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "lm-btn"; btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-label", label); btn.title = label;
  const pop = document.createElement("ul");
  pop.className = "lm-pop"; pop.setAttribute("role", "listbox"); pop.setAttribute("aria-label", label); pop.tabIndex = -1;
  host.replaceChildren(btn, pop);

  const items = options.map((o) => {
    const li = document.createElement("li");
    li.className = "lm-item"; li.setAttribute("role", "option"); li.dataset["v"] = o.value;
    li.innerHTML = `<span class="lm-code"></span><span class="lm-name"></span>${TICK}`;
    (li.querySelector(".lm-code") as HTMLElement).textContent = o.short;
    (li.querySelector(".lm-name") as HTMLElement).textContent = o.label;
    li.addEventListener("click", () => { choose(o.value); close(true); });
    li.addEventListener("mousemove", () => highlight(options.indexOf(o)));
    pop.appendChild(li);
    return li;
  });

  const paint = () => {
    const cur = options.find((o) => o.value === value)!;
    btn.innerHTML = `${GLOBE}<span>${cur.short}</span>${CHEV}`;
    items.forEach((li) => li.setAttribute("aria-selected", String(li.dataset["v"] === value)));
  };
  const highlight = (i: number) => { act = (i + options.length) % options.length; items.forEach((li, n) => li.classList.toggle("act", n === act)); };
  const isOpen = () => host.classList.contains("open");
  const open = () => { host.classList.add("open"); btn.setAttribute("aria-expanded", "true"); highlight(options.findIndex((o) => o.value === value)); pop.focus({ preventScroll: true }); };
  const close = (refocus = false) => { host.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); if (refocus) btn.focus(); };
  const choose = (v: string) => { if (v === value) return; value = v; paint(); onChange(v); };

  btn.addEventListener("click", () => (isOpen() ? close() : open()));
  pop.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(act + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(act - 1); }
    else if (e.key === "Home") { e.preventDefault(); highlight(0); }
    else if (e.key === "End") { e.preventDefault(); highlight(options.length - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(options[act]!.value); close(true); }
    else if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") e.preventDefault(); close(e.key === "Escape"); }
  });
  btn.addEventListener("keydown", (e) => { if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !isOpen()) { e.preventDefault(); open(); } });
  document.addEventListener("pointerdown", (e) => { if (isOpen() && !host.contains(e.target as Node)) close(); });
  paint();
  return { set(v) { if (options.some((o) => o.value === v) && v !== value) { value = v; paint(); } }, get: () => value };
}

export const LANG_OPTIONS: LangOption[] = [
  { value: "en", label: "English", short: "EN" },
  { value: "pt", label: "Português", short: "PT" },
  { value: "es", label: "Español", short: "ES" },
];
