import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { constants } from 'starknet';
import { useAccount } from '../src/starknet/StarknetProvider';
import { providerForChain, voyagerBaseUrlForChain, voyagerTxUrl } from '../src/constants';
import { formatTokenAmount } from '../src/payments/tokens';
import { checkVault, isStarknetAddress, strkTransferCall, type AccountKind, type VaultStatus } from '../src/vault/pqAccount';

const KIND_COPY: Record<AccountKind, { label: string; tone: string; detail: string }> = {
    'falcon-512': {
        label: 'Quantum-safe · Falcon-512',
        tone: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
        detail: 'Transactions from this account need a Falcon-512 signature, a post-quantum scheme. A quantum computer that breaks ECDSA still cannot move these funds.',
    },
    classical: {
        label: 'Classical key · ECDSA',
        tone: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
        detail: 'A standard Starknet account. It is secure today, but its signature scheme is not post-quantum.',
    },
    unknown: {
        label: 'Unrecognised account',
        tone: 'border-white/15 bg-white/5 text-gray-300',
        detail: 'This contract does not expose a public key in a layout we recognise, so we cannot tell which signature scheme protects it.',
    },
    'not-deployed': {
        label: 'Not deployed yet',
        tone: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
        detail: 'Nothing is deployed at this address. A new vault receives funds at its address before it is deployed, so make sure the owner gave you this address.',
    },
};

const parseStrk = (value: string): bigint | null => {
    const match = value.trim().match(/^(\d+)(?:\.(\d{0,18}))?$/);
    if (!match) return null;
    return BigInt(match[1]) * 10n ** 18n + BigInt((match[2] ?? '').padEnd(18, '0') || '0');
};

const QuantumVault: React.FC = () => {
    const { account, isConnected, chainId: walletChainId } = useAccount();
    const [network, setNetwork] = useState<'sepolia' | 'mainnet'>('sepolia');
    const chainId = network === 'mainnet' ? constants.StarknetChainId.SN_MAIN : constants.StarknetChainId.SN_SEPOLIA;
    const [input, setInput] = useState('');
    const [status, setStatus] = useState<VaultStatus | null>(null);
    const [checking, setChecking] = useState(false);
    const [amount, setAmount] = useState('');
    const [sending, setSending] = useState(false);

    const runCheck = async () => {
        if (!isStarknetAddress(input)) {
            toast.error('Enter a Starknet address (0x…).');
            return;
        }
        setChecking(true);
        setStatus(null);
        try {
            setStatus(await checkVault(providerForChain(chainId), input));
        } catch (error: any) {
            toast.error(error?.message || 'Could not read this address.');
        } finally {
            setChecking(false);
        }
    };

    const sendToVault = async () => {
        if (!status || !account) return;
        const wei = parseStrk(amount);
        if (!wei || wei <= 0n) {
            toast.error('Enter a STRK amount.');
            return;
        }
        if (walletChainId !== chainId) {
            toast.error(`Switch your wallet to ${network === 'mainnet' ? 'Mainnet' : 'Sepolia'} first.`);
            return;
        }
        setSending(true);
        try {
            const tx = await account.execute([strkTransferCall(status.address, wei)]);
            toast.success(
                <a href={voyagerTxUrl(chainId, tx.transaction_hash)} target="_blank" rel="noreferrer" className="underline">Sent. View on Voyager</a>,
            );
            setAmount('');
        } catch (error: any) {
            toast.error(error?.message || 'The wallet did not send the transfer.');
        } finally {
            setSending(false);
        }
    };

    const copy = status ? KIND_COPY[status.kind] : null;

    return (
        <div className="max-w-3xl mx-auto space-y-6 pb-16">
            <div className="text-center space-y-3">
                <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-300 text-xs font-semibold">Preview · testnet first</span>
                <h1 className="font-display text-4xl sm:text-5xl font-semibold tracking-tight text-white">Quantum-safe vault</h1>
                <p className="text-gray-400 max-w-2xl mx-auto">
                    A vault is a Starknet account that signs with Falcon-512, a post-quantum signature, instead of ECDSA.
                    Starknet's proofs are already hash-based, and account abstraction lets the account itself be quantum-safe today.
                </p>
            </div>

            <div className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                    <h2 className="text-lg font-semibold text-white">Check an address</h2>
                    <div className="flex rounded-full border border-white/10 p-1 text-xs">
                        {(['sepolia', 'mainnet'] as const).map((n) => (
                            <button
                                key={n}
                                onClick={() => { setNetwork(n); setStatus(null); }}
                                className={`px-3 py-1 rounded-full capitalize ${network === n ? 'bg-white/10 text-white' : 'text-gray-400 hover:text-white'}`}
                            >
                                {n}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                    <input
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && runCheck()}
                        placeholder="0x… vault or account address"
                        className="flex-1 rounded-2xl bg-black/40 border border-white/10 px-4 py-3 font-mono text-sm text-white placeholder:text-gray-600 focus:outline-none focus:border-emerald-500/40"
                    />
                    <button
                        onClick={runCheck}
                        disabled={checking}
                        className="rounded-2xl bg-emerald-500 px-5 py-3 font-bold text-black hover:bg-emerald-400 disabled:opacity-50"
                    >
                        {checking ? 'Checking…' : 'Check'}
                    </button>
                </div>

                {status && copy && (
                    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
                        <span className={`inline-flex px-3 py-1 rounded-full border text-xs font-semibold ${copy.tone}`}>{copy.label}</span>
                        <p className="text-sm text-gray-300">{copy.detail}</p>
                        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <div>
                                <dt className="text-gray-500">STRK balance</dt>
                                <dd className="text-white font-mono">{status.strkBalance === undefined ? '—' : formatTokenAmount(status.strkBalance, 18)}</dd>
                            </div>
                            <div>
                                <dt className="text-gray-500">Explorer</dt>
                                <dd>
                                    <a href={`${voyagerBaseUrlForChain(chainId)}/contract/${status.address}`} target="_blank" rel="noreferrer" className="text-emerald-300 underline break-all">
                                        {status.address.slice(0, 10)}…{status.address.slice(-6)}
                                    </a>
                                </dd>
                            </div>
                        </dl>

                        <div className="border-t border-white/10 pt-3 space-y-2">
                            <p className="text-xs text-gray-500">Send STRK to this address from your connected wallet. This is a public transfer, not a private STRK20 payment.</p>
                            <div className="flex flex-col sm:flex-row gap-2">
                                <input
                                    value={amount}
                                    onChange={(e) => setAmount(e.target.value)}
                                    inputMode="decimal"
                                    placeholder="Amount in STRK"
                                    className="flex-1 rounded-2xl bg-black/40 border border-white/10 px-4 py-2.5 text-sm text-white placeholder:text-gray-600 focus:outline-none"
                                />
                                <button
                                    onClick={sendToVault}
                                    disabled={!isConnected || sending}
                                    className="rounded-2xl border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-40"
                                >
                                    {!isConnected ? 'Connect a wallet to send' : sending ? 'Sending…' : 'Send STRK'}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                    <h3 className="font-semibold text-white mb-1">What is protected</h3>
                    <p className="text-gray-400">Who can move the funds. Only the Falcon-512 key can authorize a transaction from the vault.</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                    <h3 className="font-semibold text-white mb-1">What is not yet</h3>
                    <p className="text-gray-400">Vault balances are public. Private STRK20 balances still need Ready or Xverse, which sign with ECDSA today.</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                    <h3 className="font-semibold text-white mb-1">Status</h3>
                    <p className="text-gray-400">The vault contracts are OpenZeppelin's experimental, unaudited post-quantum accounts. Use testnet funds only.</p>
                </div>
            </div>
        </div>
    );
};

export default QuantumVault;
