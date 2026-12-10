// Printing helper shared by the character sheet and the DM notes: write the
// document into a hidden iframe inside the page and hand it to the print dialog.
// A popup window would linger, blur the app and leaves "about:blank" in headers.
export function printHtml(html, opts){
  const o = opts || {};
  if (typeof document === "undefined") return false;   // testable outside a browser
  let frame = document.getElementById("sheetprint");
  if (frame) frame.remove();
  frame = document.createElement("iframe");
  frame.id = "sheetprint";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);

  const win = frame.contentWindow;
  if (!win){ frame.remove(); return false; }
  const doc = win.document;
  doc.open();
  doc.write(html);
  doc.close();

  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    try { frame.remove(); } catch (e) {}
    if (typeof o.onDone === "function") o.onDone();
  };
  win.addEventListener("afterprint", done, {once: true});
  setTimeout(() => { if (!finished){ try { win.focus(); win.print(); } catch (e) {} } }, o.delay || 150);
  setTimeout(done, 90000);   // a cancelled dialog may never fire afterprint
  return true;
}

// Self-check: the helper must refuse to invent a frame when there is no DOM.
export function selfTestPrintDoc(){
  const ok = typeof printHtml === "function" && !printHtml("<p/>") ;
  return {ok, checks: 1, failures: ok ? [] : ["printHtml should return false without a DOM"]};
}
