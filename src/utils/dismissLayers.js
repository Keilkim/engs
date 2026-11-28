// Pure rules for the app's one dismiss layer (useDismissable wires them to the DOM).
//
// Every transient surface (a word menu, the chat sheet, a panel, a dialog, the confirm
// sheet) opens a layer while it is shown. Escape closes the top-most one, so one press
// closes one surface. A layer that is `within` an element (a status line) only takes
// Escape while focus is inside it, so it never steals the key from the screen behind.

/** Escape as a request to close, not the end of an IME composition or a key already taken. */
export function isDismissKey(event) {
  return !!event && event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented;
}

const holdsFocus = (layer, target) => {
  try { return typeof layer.within === 'function' && !!layer.within(target); } catch { return false; }
};

/** The layer an Escape aimed at `target` belongs to: the newest open one that may take it. */
export function topLayer(layers, target = null) {
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    const layer = layers[i];
    if (!layer.within || holdsFocus(layer, target)) return layer;
  }
  return null;
}

export function createLayerStack() {
  const layers = [];
  return {
    /** Opens `layer` ({ onDismiss?, within? }) on top; returns the function that closes it. */
    open(layer) {
      layers.push(layer);
      return () => {
        const index = layers.indexOf(layer);
        if (index >= 0) layers.splice(index, 1);
      };
    },
    get size() { return layers.length; },
    /** Whether something sits over the screen (focus-scoped layers do not count). */
    covered() { return layers.some(layer => !layer.within); },
    /**
     * Routes one keydown: true when a layer took it (the caller then prevents the default).
     * A layer without onDismiss (a dialog with one required action) still takes Escape,
     * so the key never falls through to the screen behind it.
     */
    handleKey(event) {
      if (!isDismissKey(event)) return false;
      const layer = topLayer(layers, event.target);
      if (!layer) return false;
      layer.onDismiss?.();
      return true;
    },
  };
}
