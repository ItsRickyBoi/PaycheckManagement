(function () {
  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
  }

  function hasGsap() {
    return typeof window.gsap !== 'undefined' && !prefersReducedMotion();
  }

  function animateEntrance(selector, opts) {
    var nodes = Array.prototype.slice
      .call(document.querySelectorAll(selector))
      .filter(function (el) {
        return !el.hidden && el.offsetParent !== null;
      });
    if (!nodes.length || !hasGsap()) return;
    var o = opts || {};
    window.gsap.from(nodes, {
      opacity: 0,
      y: o.y !== undefined ? o.y : 12,
      duration: o.duration !== undefined ? o.duration : 0.36,
      stagger: o.stagger !== undefined ? o.stagger : 0.045,
      ease: o.ease || 'power2.out',
      clearProps: 'transform,opacity',
    });
  }

  function animateModalOpen(panelEl) {
    if (!panelEl || !hasGsap()) return;
    window.gsap.fromTo(
      panelEl,
      { opacity: 0, y: 14, scale: 0.98 },
      {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.22,
        ease: 'power2.out',
        clearProps: 'transform,opacity',
      },
    );
  }

  function countUpNumber(el, target, formatter, opts) {
    if (!el) return;
    var end = Number(target) || 0;
    var fmt =
      typeof formatter === 'function'
        ? formatter
        : function (v) {
            return String(Math.round(v));
          };
    if (!hasGsap() || end === 0) {
      el.textContent = fmt(end);
      return;
    }
    var state = { val: 0 };
    var o = opts || {};
    window.gsap.to(state, {
      val: end,
      duration: o.duration !== undefined ? o.duration : 0.65,
      ease: 'power2.out',
      onUpdate: function () {
        el.textContent = fmt(Math.round(state.val));
      },
      onComplete: function () {
        el.textContent = fmt(end);
      },
    });
  }

  window.AppMotion = {
    reduced: prefersReducedMotion,
    animateEntrance: animateEntrance,
    animateModalOpen: animateModalOpen,
    countUpNumber: countUpNumber,
  };
})();
