(function () {
    const TIER_PRESETS = {
        free: { rate_limit: 10, monthly_quota: 15000 },
        standard: { rate_limit: 75, monthly_quota: 75000 },
        premium: { rate_limit: 300, monthly_quota: 600000 },
    };
    const TZ_KEY = "api-gate-tz";

    document.querySelectorAll("[data-copy]").forEach(function (el) {
        el.addEventListener("click", function () {
            const value = el.getAttribute("data-copy") || "";
            if (!value || !navigator.clipboard) {
                return;
            }
            navigator.clipboard.writeText(value).then(function () {
                // Icon buttons swap glyphs via CSS; labelled buttons swap their text.
                const isIcon = el.querySelector(".i-done") !== null;
                const original = isIcon ? null : el.textContent;
                el.classList.add("is-copied");
                if (!isIcon) {
                    el.textContent = "Copied";
                }
                setTimeout(function () {
                    el.classList.remove("is-copied");
                    if (!isIcon) {
                        el.textContent = original;
                    }
                }, 1200);
            });
        });
    });

    const createdCopy = document.querySelector("[data-autofocus-copy]");
    if (createdCopy) {
        createdCopy.focus();
    }

    const tierSelect = document.querySelector("[data-tier-presets]");
    if (tierSelect) {
        const form = tierSelect.form;
        const rate = form && form.querySelector("#rate_limit");
        const quota = form && form.querySelector("#monthly_quota");
        tierSelect.addEventListener("change", function () {
            const preset = TIER_PRESETS[tierSelect.value];
            if (!preset) {
                return;
            }
            if (rate) {
                rate.value = String(preset.rate_limit);
            }
            if (quota) {
                quota.value = String(preset.monthly_quota);
            }
        });
    }

    const quotaBox = document.getElementById("update_quota");
    const rateBox = document.getElementById("update_rate_limit");
    const quotaInput = document.getElementById("monthly_quota");
    const rateInput = document.getElementById("rate_limit");
    if (quotaBox && quotaInput && rateBox && rateInput) {
        function syncDisabled() {
            quotaInput.disabled = !quotaBox.checked;
            rateInput.disabled = !rateBox.checked;
        }
        quotaBox.addEventListener("change", syncDisabled);
        rateBox.addEventListener("change", syncDisabled);
        syncDisabled();
    }

    document.querySelectorAll("form[data-once]").forEach(function (form) {
        form.addEventListener("submit", function () {
            const btn = form.querySelector("[type=submit]");
            if (btn) {
                btn.disabled = true;
            }
        });
    });

    document.querySelectorAll("form[data-live-search]").forEach(function (form) {
        const input = form.querySelector("input[type=search]");
        if (!input) {
            return;
        }
        let timer = null;
        input.addEventListener("input", function () {
            clearTimeout(timer);
            timer = setTimeout(function () {
                form.submit();
            }, 450);
        });
    });

    function applyTimezone(mode) {
        const local = mode === "local";
        document.querySelectorAll(".tz-btn").forEach(function (btn) {
            btn.classList.toggle("is-active", btn.getAttribute("data-tz") === mode);
        });
        document.querySelectorAll("time[datetime]").forEach(function (el) {
            const raw = el.getAttribute("datetime");
            if (!raw) {
                return;
            }
            const dt = new Date(raw);
            if (Number.isNaN(dt.getTime())) {
                return;
            }
            const dateOnly = el.getAttribute("data-date-only") === "1";
            if (!local) {
                if (el.dataset.utcLabel) {
                    el.textContent = el.dataset.utcLabel;
                    return;
                }
            }
            const opts = dateOnly
                ? { year: "numeric", month: "2-digit", day: "2-digit" }
                : { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" };
            el.textContent = new Intl.DateTimeFormat(undefined, opts).format(dt);
        });
    }

    document.querySelectorAll("time[datetime]").forEach(function (el) {
        el.dataset.utcLabel = el.textContent;
    });
    const savedTz = localStorage.getItem(TZ_KEY) || "utc";
    applyTimezone(savedTz);
    document.querySelectorAll(".tz-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
            const mode = btn.getAttribute("data-tz") || "utc";
            localStorage.setItem(TZ_KEY, mode);
            applyTimezone(mode);
        });
    });

    const palette = document.getElementById("jump-palette");
    function openPalette() {
        if (palette && typeof palette.showModal === "function") {
            palette.showModal();
        }
    }
    function closePalette() {
        if (palette && palette.open) {
            palette.close();
        }
    }
    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
            closePalette();
            return;
        }
        const inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || "");
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            openPalette();
            return;
        }
        if (e.key === "/" && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            openPalette();
        }
    });
    const focusSearch = document.querySelector("[data-palette-search]");
    if (focusSearch) {
        focusSearch.addEventListener("click", function () {
            closePalette();
            const search = document.querySelector("input[type=search]");
            if (search) {
                search.focus();
                search.select();
            }
        });
    }

})();
