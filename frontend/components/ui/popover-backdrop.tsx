/**
 * Subtle full-screen blur behind an open popover or dropdown.
 * Sits below the popover (z-99) and never intercepts pointer events.
 */
export function PopoverBackdrop() {
    return (
        <div aria-hidden="true" className="bg-overlay pointer-events-none fixed inset-0 z-[99]" />
    );
}
