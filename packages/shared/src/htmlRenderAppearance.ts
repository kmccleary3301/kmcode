import { widgetCss } from "@stream-mdx/widget-theme";

// Runs inside the isolated attachment, either in an iframe or a top-level native WebView.
// Author CSS wins in the default layer. Only an explicit reader preference overrides it.
export const HTML_RENDER_APPEARANCE_MARKUP = `<style id="t3-widget-appearance">${widgetCss}
@layer stream-mdx {
  :where(.smx-grid, [data-widget-grid]) {
    display: grid;
    gap: var(--widget-gap);
    grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--widget-column-min, 330px)), 1fr));
  }
  :where(.smx-grid, [data-widget-grid]) > * { min-inline-size: 0; margin-block: 0; }
}
[data-t3-render-stack] { grid-template-columns: minmax(0, 1fr) !important; }
[data-t3-render-stack] > * { min-width: 0 !important; grid-column: auto !important; }
[data-t3-render-type] { font-size: 12px !important; line-height: 1.4 !important; }
</style><script>(function(){
  const stack = 'data-t3-render-stack', type = 'data-t3-render-type';
  let active = false;
  const sizes = new ResizeObserver(entries => {
    if (!active) return;
    for (const {target, contentRect} of entries) {
      if (target.isConnected) target.toggleAttribute(stack, contentRect.width < 672);
    }
  });

  // Only reflow grids of substantial panels, never a toolbar, metric strip or data row.
  function isPanel(node) {
    if (!node.matches('article, section, aside, div') || node.childElementCount < 2) return false;
    if (node.localName !== 'div') return true;
    const style = getComputedStyle(node);
    return parseFloat(style.paddingLeft) >= 8 && parseFloat(style.borderLeftWidth) > 0;
  }
  // Read sizes before applying changes so a long dashboard does not reflow for every label.
  const smallText = new Set();
  function applyType() {
    for (const node of smallText) node.setAttribute(type, '');
    smallText.clear();
  }
  function inspect(node) {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches('main, section, article, div, body')) {
      if (node.childElementCount >= 2 && getComputedStyle(node).display === 'grid' &&
          Array.prototype.every.call(node.children, isPanel)) {
        sizes.observe(node);
      } else {
        sizes.unobserve(node);
        node.removeAttribute(stack);
      }
    }
    if (node.matches('style, script, template, sub, sup') || node.closest('math, .katex')) return;
    const text = node.matches('input, textarea, select') ||
      Array.prototype.some.call(node.childNodes, child => child.nodeType === 3 && child.data.trim());
    if (!text || parseFloat(getComputedStyle(node).fontSize) >= 12) return;
    // A badge or value in a fixed-width track has no room for a larger font.
    if (node.parentElement && getComputedStyle(node.parentElement).display === 'grid' &&
        node.clientWidth < 80) return;
    smallText.add(node);
  }
  function visit(node) {
    if (!(node instanceof HTMLElement)) return;
    inspect(node);
    for (const child of node.querySelectorAll('*')) inspect(child);
  }
  const changes = new MutationObserver(records => {
    for (const record of records) {
      const node = record.target;
      if (!(node instanceof HTMLElement)) continue;
      if (record.type === 'attributes') {
        node.removeAttribute(type);
        inspect(node.parentElement);
        visit(node);
      } else {
        inspect(node);
        for (const child of record.addedNodes) visit(child);
        for (const child of record.removedNodes) {
          if (!(child instanceof HTMLElement) || child.isConnected) continue;
          sizes.unobserve(child);
          for (const grid of child.querySelectorAll('div, article, section, main')) sizes.unobserve(grid);
        }
      }
    }
    applyType();
  });
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== window.parent || message?.jsonrpc !== '2.0' ||
        message.method !== 't3/notifications/widget-appearance') return;
    const enabled = message.params?.enhanced;
    if (typeof enabled !== 'boolean' || enabled === active) return;
    active = enabled;
    if (active) {
      visit(document.body);
      applyType();
      changes.observe(document.body, {subtree:true, childList:true, attributes:true,
        attributeFilter:['class','style','hidden']});
    } else {
      changes.disconnect();
      sizes.disconnect();
      for (const node of document.querySelectorAll('['+stack+'],['+type+']')) {
        node.removeAttribute(stack);
        node.removeAttribute(type);
      }
    }
  });
})();</script>`;
