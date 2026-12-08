import React, { useState } from 'react';

const CloseIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" className={className || "h-6 w-6"} fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
    </svg>
);

const FooterBanner: React.FC = () => {
    const [isVisible, setIsVisible] = useState(true);

    if (!isVisible) {
        return null;
    }

    return (
        <div className="fixed bottom-4 left-4 right-4 z-20 flex justify-center pointer-events-none">
            <div className="pointer-events-auto relative w-full max-w-3xl overflow-hidden rounded-2xl p-px bg-g-dusk shadow-[0_20px_50px_-20px_rgba(10,3,20,0.9)]">
                <div className="flex items-center gap-3 rounded-[15px] bg-surface/95 backdrop-blur-xl px-4 py-3 sm:px-5">
                    <span className="hidden sm:grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-g-glow text-ink font-bold">$</span>
                    <div className="min-w-0 flex-1">
                        <p className="font-semibold text-sm sm:text-base text-white">Private USDC payouts are live in beta</p>
                        <p className="text-xs sm:text-sm text-gray-300">Pay a whole list privately in one approval through compatible STRK20 wallets.</p>
                    </div>
                    <button
                        onClick={() => setIsVisible(false)}
                        className="flex-shrink-0 p-2 rounded-full bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white transition-colors"
                        aria-label="Dismiss banner"
                    >
                        <CloseIcon className="h-4 w-4" />
                    </button>
                </div>
            </div>
        </div>
    );
};

export default FooterBanner;
