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
import { useAccount, useDisconnect } from './src/starknet/StarknetProvider';
import { trackFunnel } from './src/analytics/funnel';
import { parseClaimLink } from './src/payments/claimLinks';
import { constants } from 'starknet';
import type { AppView } from './src/appView';

// Replaced grid with organic mesh gradients
const Hero: React.FC<{ onConnect: () => void }> = ({ onConnect }) => (
    <div className="relative w-full text-center py-12 sm:py-16 md:py-20 px-4 overflow-hidden">
        {/* Organic Light Blobs (Mesh Gradient) */}
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[600px] bg-gradient-to-tr from-indigo-500/20 via-purple-500/10 to-transparent blur-[120px] rounded-full pointer-events-none animate-float-slow opacity-60 mix-blend-screen"></div>
        <div className="absolute bottom-0 right-0 w-[800px] h-[800px] bg-gradient-to-bl from-rose-500/10 via-orange-500/5 to-transparent blur-[100px] rounded-full pointer-events-none opacity-40 mix-blend-screen"></div>

        {/* Badge */}
        <div className="relative z-10 inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/5 border border-white/10 text-orange-200/80 text-sm font-medium tracking-wide mb-8 animate-fade-in backdrop-blur-md">
            <span className="w-1.5 h-1.5 rounded-full bg-orange-400"></span>
            <span>BrotherPay beta · STRK20 privacy on Starknet</span>
        </div>

        {/* Main Text */}
        <div className="relative z-10 max-w-5xl mx-auto space-y-8">
            <h1 className="font-display text-5xl sm:text-7xl md:text-8xl lg:text-9xl font-semibold tracking-tighter text-white leading-[0.9] text-gradient-warm">
                PAY PEOPLE.<br /> REVEAL LESS.
            </h1>
            <p className="max-w-2xl mx-auto text-gray-400 text-lg sm:text-xl font-light leading-relaxed tracking-wide">
                Pay contributors, KOLs, and ambassadors in private USDC or STRK, one at a time or a whole list in one approval. <br className="hidden sm:block" />
                Recipients who aren't set up yet get a claim link. Payments settle through Starknet's STRK20 privacy pool.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
                <button onClick={onConnect} className="w-full sm:w-auto rounded-full bg-orange-500 px-7 py-3.5 font-bold text-black hover:bg-orange-400 transition-colors">
                    Connect wallet to pay
                </button>
                <a href="/home/" className="w-full sm:w-auto rounded-full border border-white/15 bg-white/5 px-7 py-3.5 font-semibold text-white hover:bg-white/10 transition-colors">
                    How it works
                </a>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-3xl mx-auto pt-5 text-left">
                {[
                    ['1', 'Connect Xverse or Ready'],
                    ['2', 'Activate STRK20 privacy'],
                    ['3', 'Pay one person or a whole list'],
                ].map(([number, label]) => (
                    <div key={number} className="rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 flex items-center gap-3">
                        <span className="w-7 h-7 rounded-full bg-orange-500/15 text-orange-300 flex items-center justify-center text-xs font-bold">{number}</span>
                        <span className="text-sm text-gray-300">{label}</span>
                    </div>
                ))}
            </div>
        </div>
    </div>
);

const App: React.FC = () => {
    const initialParams = new URLSearchParams(window.location.search);
    const paymentRecipient = initialParams.get('pay') || undefined;
    const activationInvite = initialParams.get('invite') === '1';
    const [claimLink] = useState(() => parseClaimLink(window.location.hash) ?? undefined);
    const [currentView, setCurrentView] = useState<AppView>(initialParams.get('view') === 'vault' ? 'vault' : 'private-wallet');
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
        <div className="relative min-h-screen bg-[#080808] text-white font-sans selection:bg-orange-500/30">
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
