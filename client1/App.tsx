import React, { useEffect, useRef, useState } from 'react';
import Header from './components/Header';
import SearchBox from './components/SearchBox';
import FooterBanner from './components/FooterBanner';
import Profile from './components/Profile';
import Pricing from './components/Pricing';
import WalletModal from './components/WalletModal';
import ActivityTicker from './components/ActivityTicker';
import IdentityDashboard from './components/IdentityDashboard';
import PrivateWallet from './components/PrivateWallet';
import PrivateContacts from './components/PrivateContacts';
import AnalyticsConsent from './components/AnalyticsConsent';
import QuantumVault from './components/QuantumVault';
import PayoutsDashboard from './components/PayoutsDashboard';
import { useAccount, useDisconnect } from './src/starknet/StarknetProvider';
import { trackFunnel } from './src/analytics/funnel';
import { parseClaimLink } from './src/payments/claimLinks';
import { constants } from 'starknet';
import type { AppView } from './src/appView';

const HERO_ROWS: Array<[string, string, string, boolean]> = [
    ['alice.real', 'ready · direct', '500.00', true],
    ['kol-vn.stark', 'ready · direct', '350.00', true],
    ['mod-dao.stark', 'claim link', '200.00', false],
    ['0x04a1…c9f2', 'claim link', '100.00', false],
];

const Hero: React.FC<{ onConnect: () => void }> = ({ onConnect }) => (
    <section className="relative w-full max-w-7xl mx-auto px-4 sm:px-6 pt-10 pb-6 sm:pt-16 lg:pt-20">
        {/* Palette glows: dusk (peach to violet) behind the copy, ember behind the card */}
        <div aria-hidden className="pointer-events-none absolute -top-24 -left-24 h-[520px] w-[520px] rounded-full bg-g-dusk opacity-25 blur-[120px]"></div>
        <div aria-hidden className="pointer-events-none absolute top-24 right-0 h-[420px] w-[420px] rounded-full bg-g-ember opacity-20 blur-[110px] animate-float-slow"></div>

        <div className="relative z-10 grid items-center gap-12 lg:grid-cols-[1.1fr_1fr] lg:gap-16">
            <div className="text-center lg:text-left">
                <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/25 bg-orange-500/10 px-3.5 py-1.5 text-xs sm:text-sm font-medium text-orange-200 animate-fade-in">
                    <span className="h-1.5 w-1.5 rounded-full bg-orange-400 shadow-[0_0_10px_#FAAE7B]"></span>
                    BrotherPay beta · STRK20 privacy on Starknet
                </div>
                <h1 className="mt-6 font-display text-5xl sm:text-6xl lg:text-7xl font-semibold tracking-tight leading-[0.95] text-white">
                    Pay people.<br /><span className="text-gradient-warm">Reveal less.</span>
                </h1>
                <p className="mt-6 max-w-xl mx-auto lg:mx-0 text-base sm:text-lg leading-relaxed text-gray-300">
                    Pay contributors, KOLs and ambassadors in private USDC or STRK, one at a time or a whole list in one approval.
                    Anyone not set up yet gets a claim link. Everything settles through Starknet's STRK20 privacy pool.
                </p>
                <div className="mt-8 flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-3">
                    <button onClick={onConnect} className="btn-primary w-full sm:w-auto rounded-full px-7 py-3.5 text-base">
                        Connect wallet to pay
                    </button>
                    <a href="/home/" className="w-full sm:w-auto rounded-full border border-white/15 bg-white/5 px-7 py-3.5 text-center font-semibold text-white hover:bg-white/10 transition-colors">
                        How it works
                    </a>
                </div>
                <ol className="mt-8 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-left">
                    {['Connect Xverse or Ready', 'Activate STRK20 privacy', 'Pay one person or a list'].map((label, i) => (
                        <li key={label} className="flex items-center gap-3 rounded-2xl border border-white/10 bg-surface/60 px-3.5 py-3">
                            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-g-glow text-xs font-bold text-ink">{i + 1}</span>
                            <span className="text-sm text-gray-200">{label}</span>
                        </li>
                    ))}
                </ol>
            </div>

            {/* Example payout card */}
            <div className="relative mx-auto w-full max-w-md lg:max-w-none" role="img" aria-label="Example payout: four recipients, 1,150 USDC in one approval">
                <div className="absolute -inset-px rounded-[28px] bg-g-dusk opacity-60"></div>
                <div className="relative overflow-hidden rounded-[27px] bg-surface">
                    <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
                        <div>
                            <p className="text-xs uppercase tracking-[0.14em] text-gray-400">Campaign payout</p>
                            <p className="mt-0.5 font-display text-lg font-semibold text-white">October ambassadors</p>
                        </div>
                        <span className="rounded-full bg-purple-900/60 border border-purple-400/20 px-3 py-1 text-xs font-semibold text-purple-200">USDC</span>
                    </div>
                    <ul>
                        {HERO_ROWS.map(([who, tag, amount, ready]) => (
                            <li key={who} className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-white/5">
                                <div className="flex items-center gap-3 min-w-0">
                                    <span className={`h-9 w-9 shrink-0 rounded-full ${ready ? 'bg-g-glow' : 'bg-g-night'}`}></span>
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-medium text-white">{who}</p>
                                        <p className={`text-xs ${ready ? 'text-emerald-300' : 'text-purple-300'}`}>{tag}</p>
                                    </div>
                                </div>
                                <span className="font-mono text-sm text-gray-100">{amount}</span>
                            </li>
                        ))}
                    </ul>
                    <div className="flex items-center justify-between gap-3 bg-surface-2 px-5 py-4">
                        <div>
                            <p className="text-xs text-gray-400">Total · one approval</p>
                            <p className="font-mono text-lg font-semibold text-white">1,150.00 USDC</p>
                        </div>
                        <span className="rounded-xl bg-g-glow px-4 py-2 text-sm font-semibold text-ink">Pay 4 privately</span>
                    </div>
                </div>
            </div>
        </div>
    </section>
);

const App: React.FC = () => {
    const initialParams = new URLSearchParams(window.location.search);
    const paymentRecipient = initialParams.get('pay') || undefined;
    const activationInvite = initialParams.get('invite') === '1';
    const [claimLink] = useState(() => parseClaimLink(window.location.hash) ?? undefined);
    const [currentView, setCurrentView] = useState<AppView>(() => {
        const view = initialParams.get('view');
        return view === 'vault' || view === 'payouts' ? view : 'private-wallet';
    });
    const [isWalletModalOpen, setIsWalletModalOpen] = useState(false);
    const [targetRecipient, setTargetRecipient] = useState<string | undefined>(paymentRecipient);
    const { address, isConnected, chainId } = useAccount();
    const { disconnect } = useDisconnect();
    const wasConnected = useRef(false);

    useEffect(() => {
        if (isConnected && !wasConnected.current) {
            trackFunnel('wallet_connected', { network: chainId === constants.StarknetChainId.SN_MAIN ? 'mainnet' : chainId === constants.StarknetChainId.SN_SEPOLIA ? 'sepolia' : 'unknown' });
        }
        wasConnected.current = isConnected;
    }, [chainId, isConnected]);

    const handleConnectWallet = () => {
        trackFunnel('wallet_connect_opened');
        setIsWalletModalOpen(true);
    };

    const handleDisconnectWallet = async () => {
        await disconnect();
        setTargetRecipient(undefined);
        if (currentView === 'profile' || currentView === 'identity') setCurrentView('private-wallet');
    };

    // Clear targetRecipient when navigating away from private-wallet
    const handleNavigate = (view: AppView) => {
        if (view === 'private-wallet' && currentView !== 'private-wallet') {
            trackFunnel('private_wallet_opened', { entry: 'navigation' });
        }
        if (view !== 'private-wallet') {
            setTargetRecipient(undefined);
            const params = new URLSearchParams(window.location.search);
            if (params.has('pay') || params.has('invite')) {
                window.history.replaceState({}, '', window.location.pathname);
            }
        }
        setCurrentView(view);
    };

    return (
        <div className="relative min-h-screen text-white font-sans">
            <Header
                currentView={currentView}
                setCurrentView={handleNavigate}
                walletAddress={isConnected ? address ?? null : null}
                onConnect={handleConnectWallet}
                onDisconnect={handleDisconnectWallet}
            />

            <main className="relative flex-grow flex flex-col items-center justify-start w-full pt-32 md:pt-20 z-10">
                {currentView === 'search' && (
                    <>
                        <div className="w-full max-w-4xl px-4 pt-8 pb-4 text-center space-y-3">
                            <h1 className="font-display text-4xl sm:text-5xl font-semibold tracking-tight text-white">Names</h1>
                            <p className="text-gray-400">Optional .real names on Sepolia. Payments work with any address or .stark name, so you don't need one to pay or get paid.</p>
                            <div className="flex justify-center gap-2 pt-1">
                                <button onClick={() => setCurrentView('identity')} className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm text-white hover:bg-white/10">My names</button>
                                <button onClick={() => setCurrentView('pricing')} className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm text-white hover:bg-white/10">Name pricing</button>
                            </div>
                        </div>
                        <div className="w-full max-w-6xl mx-auto mb-8 animate-fade-in">
                            <ActivityTicker />
                        </div>
                        <div id="domain-search" className="w-full max-w-4xl px-4 z-20 mt-4 sm:mt-8">
                            <SearchBox onViewProfile={() => setCurrentView('identity')} />
                        </div>
                    </>
                )}
                {currentView === 'identity' && (
                    <div className="w-full max-w-7xl px-4 pt-6">
                        <IdentityDashboard
                            walletAddress={isConnected ? address ?? null : null}
                            onNavigateView={(v) => setCurrentView(v)}
                        />
                    </div>
                )}
                {currentView === 'private-wallet' && !isConnected && !paymentRecipient && !activationInvite && !claimLink && (
                    <Hero onConnect={handleConnectWallet} />
                )}
                {currentView === 'private-wallet' && (
                    <div className="w-full max-w-7xl px-4 pt-6">
                        <PrivateWallet
                            walletAddress={isConnected ? address ?? null : null}
                            initialRecipient={targetRecipient}
                            initialActivationInvite={activationInvite}
                            initialClaim={claimLink}
                        />
                    </div>
                )}
                {currentView === 'contacts' && (
                    <div className="w-full max-w-7xl px-4 pt-6">
                        <PrivateContacts
                            onSendClick={(recipient) => {
                                setTargetRecipient(recipient);
                                setCurrentView('private-wallet');
                            }}
                        />
                    </div>
                )}
                {currentView === 'profile' && (
                    <div className="w-full max-w-7xl px-4 pt-10">
                        <Profile walletAddress={isConnected ? address ?? null : null} />
                    </div>
                )}
                {currentView === 'pricing' && (
                    <Pricing onRegisterClick={() => setCurrentView('search')} />
                )}
                {currentView === 'payouts' && (
                    <div className="w-full max-w-7xl px-4 pt-6">
                        <PayoutsDashboard onConnect={handleConnectWallet} />
                    </div>
                )}
                {currentView === 'vault' && (
                    <div className="w-full max-w-7xl px-4 pt-6">
                        <QuantumVault />
                    </div>
                )}
            </main>

            {currentView === 'private-wallet' && !isConnected && <FooterBanner />}

            <WalletModal isOpen={isWalletModalOpen} onClose={() => setIsWalletModalOpen(false)} />
            <AnalyticsConsent />
        </div>
    );
};

export default App;
