import React from 'react';
import { constants } from 'starknet';
import { useAccount } from '../src/starknet/StarknetProvider';
import { toast } from 'react-hot-toast';
import { NAMES_VIEWS, type AppView } from '../src/appView';

const BellIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" className={className || "h-5 w-5"} fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
    </svg>
);

const UserIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" className={className || "h-5 w-5"} fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
    </svg>
);

const ChevronDownIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" className={className || "h-4 w-4"} viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
    </svg>
);

interface HeaderProps {
    currentView: AppView;
    setCurrentView: (view: AppView) => void;
    walletAddress: string | null;
    onConnect: () => void;
    onDisconnect: () => void;
}

const Header: React.FC<HeaderProps> = ({ currentView, setCurrentView, walletAddress, onConnect, onDisconnect }) => {
    const { chainId, switchNetwork } = useAccount();
    const isMainnet = chainId === constants.StarknetChainId.SN_MAIN;
    const handleNetworkSwitch = async () => {
        try {
            await switchNetwork(isMainnet ? constants.StarknetChainId.SN_SEPOLIA : constants.StarknetChainId.SN_MAIN);
        } catch (error: any) {
            toast.error(error?.message || 'The wallet could not change networks.');
        }
    };
    const formatAddress = (address: string) => {
        return `${address.slice(0, 6)}...${address.slice(-4)}`;
    };

    const getNavClass = (view: AppView) => {
        const isActive = view === 'search' ? NAMES_VIEWS.includes(currentView) : currentView === view;
        return `text-sm font-medium transition-all px-3 py-1.5 rounded-full ${
            isActive
                ? 'text-ink bg-g-glow border border-transparent shadow-[0_6px_16px_-8px_rgba(250,174,123,0.8)]'
                : 'text-gray-300 border border-transparent hover:text-white hover:bg-white/5'
        }`;
    };

    return (
        <header className="fixed top-0 left-0 right-0 z-50 p-4 transition-all duration-300">
            <nav className="glass-panel max-w-7xl mx-auto rounded-full px-6 py-3 flex items-center justify-between shadow-2xl">
                {/* Logo Area */}
                <div className="flex items-center gap-6">
                    <button onClick={() => setCurrentView('private-wallet')} className="flex items-center gap-3 group">
                        <div className="w-8 h-8 rounded-xl bg-g-dusk flex items-center justify-center text-white font-display font-bold text-lg shadow-[0_6px_18px_-6px_rgba(250,174,123,0.7)] transform group-hover:scale-105 transition-transform duration-300">
                            B
                        </div>
                        <span className="text-xl font-display font-bold tracking-tight text-white group-hover:text-gray-200 transition-colors">
                            BrotherPay
                        </span>
                    </button>

                    {/* Desktop Navigation */}
                    <div className="hidden md:flex items-center gap-2 ml-4">
                        <button onClick={() => setCurrentView('private-wallet')} className={getNavClass('private-wallet')}>Pay</button>
                        <button onClick={() => setCurrentView('payouts')} className={getNavClass('payouts')}>Payouts</button>
                        <button onClick={() => setCurrentView('contacts')} className={getNavClass('contacts')}>Contacts</button>
                        <button onClick={() => setCurrentView('search')} className={getNavClass('search')}>Names</button>
                        <button onClick={() => setCurrentView('vault')} className={getNavClass('vault')}>Vault</button>
                    </div>
                </div>

                {/* Right Actions */}
                <div className="flex items-center gap-3">
                    <button className="hidden sm:inline-flex p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition-colors" aria-label="Notifications">
                        <BellIcon className="h-5 w-5" />
                    </button>

                    <div className="h-6 w-px bg-white/10 mx-1 hidden sm:block"></div>

                    {walletAddress ? (
                        <div className="flex items-center gap-2">
                            <button
                                onClick={handleNetworkSwitch}
                                className={`hidden sm:block px-3 py-2 rounded-full border text-xs font-semibold ${isMainnet ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-blue-500/30 bg-blue-500/10 text-blue-300'}`}
                                title="Change Starknet network in your wallet"
                            >
                                {isMainnet ? 'Mainnet' : 'Sepolia'}
                            </button>
                            <button
                                onClick={() => setCurrentView('identity')}
                                className="hidden md:flex items-center justify-center p-2 rounded-full hover:bg-white/10 text-gray-300 hover:text-white transition-colors"
                                title="View Identity Dashboard"
                            >
                                <UserIcon />
                            </button>
                            <button
                                onClick={onDisconnect}
                                className="flex items-center gap-2 px-4 py-2 bg-surface-2 border border-white/10 rounded-full text-sm hover:border-white/30 transition-all group"
                            >
                                <div className="w-2 h-2 rounded-full bg-emerald-400 group-hover:shadow-[0_0_8px_rgba(107,211,166,0.6)] transition-shadow"></div>
                                <span className="font-mono text-gray-300">{formatAddress(walletAddress)}</span>
                                <ChevronDownIcon className="text-gray-500" />
                            </button>
                        </div>
                    ) : (
                        <button
                            onClick={onConnect}
                            className="btn-primary px-4 sm:px-5 py-2 rounded-full text-sm flex items-center gap-2 whitespace-nowrap"
                        >
                            <span className="sm:hidden">Connect</span><span className="hidden sm:inline">Connect wallet</span>
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                <path fillRule="evenodd" d="M3 10a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z" clipRule="evenodd" />
                                <path fillRule="evenodd" d="M13.293 14.707a1 1 0 010-1.414L16.586 10l-3.293-3.293a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
                            </svg>
                        </button>
                    )}
                </div>
            </nav>
            <div className="md:hidden mt-2 mx-auto w-fit max-w-full overflow-x-auto flex justify-center gap-0.5 glass-panel rounded-full px-1.5 py-1.5">
                <button onClick={() => setCurrentView('private-wallet')} className={getNavClass('private-wallet')}>Pay</button>
                <button onClick={() => setCurrentView('payouts')} className={getNavClass('payouts')}>Payouts</button>
                <button onClick={() => setCurrentView('contacts')} className={getNavClass('contacts')}>Contacts</button>
                <button onClick={() => setCurrentView('search')} className={getNavClass('search')}>Names</button>
                <button onClick={() => setCurrentView('vault')} className={getNavClass('vault')}>Vault</button>
            </div>
        </header>
    );
};

export default Header;
