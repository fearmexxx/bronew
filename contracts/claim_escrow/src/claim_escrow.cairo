//! Claim-link escrow helper for the STRK20 privacy pool (v3).
//!
//! A payer privately withdraws tokens to this helper and parks each amount
//! under a claim key, one per claim link. The link carries the claim key's
//! private half; the escrow only ever sees its public key.
//!
//! v3 closes claim front-running. Earlier versions took the claim secret as
//! plain calldata, so anyone who saw a pending claim could copy the secret
//! into their own claim and take the money. Now a claim carries a signature
//! by the claim key over the address that receives the funds, and the escrow
//! only pays that address, which must be the caller. Copying the call from a
//! pending transaction gets an attacker nothing: from any other caller the
//! signature does not verify.
//!
//! The claimer stays private by calling through their STRK20 shadow account
//! (the pool's shadow account anonymizer): the shadow account receives the
//! tokens and the anonymizer settles them into the claimer's open note in the
//! same transaction. A shadow account's address is deterministic, so the
//! claimer's app can sign over it before the transaction exists, and it is
//! not linked on-chain to the claimer's own account.
//!
//! Refunds work the same way with the payer's separate refund key, once the
//! link has expired. Only tokens fixed at deployment can be parked, each with
//! a per-link cap. There is no owner and nothing to upgrade.
//!
//! Deposit: the pool withdraws the total to this contract, then calls
//! `privacy_invoke(token, [(commitment_hash, refund_hash, amount, expires_at)*])`
//! in the same transaction (one external invoke per pool transaction, so every
//! link of a payout is parked at once).

use core::ecdsa::check_ecdsa_signature;
use core::poseidon::poseidon_hash_span;
use starknet::ContractAddress;

pub const CLAIM_TAG: felt252 = 'BROTHER_CLAIM:V3';
pub const REFUND_TAG: felt252 = 'BROTHER_REFUND:V3';
/// Domain tags for the messages the claim and refund keys sign.
pub const CLAIM_MESSAGE_TAG: felt252 = 'BROTHER_CLAIM_TO:V3';
pub const REFUND_MESSAGE_TAG: felt252 = 'BROTHER_REFUND_TO:V3';
/// Longest a link may stay claimable: 180 days.
pub const MAX_LINK_TTL: u64 = 180 * 24 * 60 * 60;

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct OpenNoteDeposit {
    pub note_id: felt252,
    pub token: ContractAddress,
    pub amount: u128,
}

#[derive(Copy, Drop, Serde, PartialEq, Debug, starknet::Store)]
pub struct CommitmentEntry {
    pub token: ContractAddress,
    pub amount: u128,
    pub expires_at: u64,
    pub refund_hash: felt252,
    // Last on purpose: clients read the final felt as the claimed flag.
    pub claimed: bool,
}

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct ParkEntry {
    pub commitment_hash: felt252,
    pub refund_hash: felt252,
    pub amount: u128,
    pub expires_at: u64,
}

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct TokenCap {
    pub token: ContractAddress,
    pub max_amount: u128,
}

/// A Stark-curve ECDSA signature.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct KeySignature {
    pub r: felt252,
    pub s: felt252,
}

/// `claim_key` is the x-coordinate of the link key's public point.
pub fn commitment_for(claim_key: felt252) -> felt252 {
    poseidon_hash_span(array![CLAIM_TAG, claim_key].span())
}

pub fn refund_hash_for(refund_key: felt252) -> felt252 {
    poseidon_hash_span(array![REFUND_TAG, refund_key].span())
}

/// What the claim key signs: this escrow, on this chain, may pay link
/// `commitment_hash` to `recipient`.
pub fn claim_message(
    chain_id: felt252,
    escrow: ContractAddress,
    commitment_hash: felt252,
    recipient: ContractAddress,
) -> felt252 {
    poseidon_hash_span(
        array![CLAIM_MESSAGE_TAG, chain_id, escrow.into(), commitment_hash, recipient.into()]
            .span(),
    )
}

/// What the refund key signs: this escrow, on this chain, may return
/// `commitment_hash` to `recipient` after expiry.
pub fn refund_message(
    chain_id: felt252,
    escrow: ContractAddress,
    commitment_hash: felt252,
    recipient: ContractAddress,
) -> felt252 {
    poseidon_hash_span(
        array![REFUND_MESSAGE_TAG, chain_id, escrow.into(), commitment_hash, recipient.into()]
            .span(),
    )
}

#[starknet::interface]
pub trait IClaimEscrow<TContractState> {
    /// Deposit, called by the pool only. Returns no open-note deposits.
    fn privacy_invoke(
        ref self: TContractState, token: ContractAddress, entries: Span<ParkEntry>,
    ) -> Span<OpenNoteDeposit>;
    /// Pays a live link to the caller, who must be the address the claim key signed.
    fn claim(ref self: TContractState, claim_key: felt252, signature: KeySignature) -> u128;
    /// Pays an expired, unclaimed link to the caller, who must be the address the refund key
    /// signed.
    fn refund(ref self: TContractState, refund_key: felt252, signature: KeySignature) -> u128;
    fn get_commitment(self: @TContractState, commitment_hash: felt252) -> CommitmentEntry;
    fn reserved(self: @TContractState, token: ContractAddress) -> u128;
    /// Largest amount one link may park for `token`; 0 means the token is not accepted.
    fn max_amount(self: @TContractState, token: ContractAddress) -> u128;
    fn privacy_contract(self: @TContractState) -> ContractAddress;
}

#[starknet::interface]
pub trait IERC20Minimal<TContractState> {
    fn balance_of(self: @TContractState, account: ContractAddress) -> u256;
    fn transfer(ref self: TContractState, recipient: ContractAddress, amount: u256) -> bool;
}

#[starknet::contract]
pub mod ClaimEscrow {
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{
        ContractAddress, get_block_timestamp, get_caller_address, get_contract_address, get_tx_info,
    };
    use super::{
        CommitmentEntry, IERC20MinimalDispatcher, IERC20MinimalDispatcherTrait, KeySignature,
        MAX_LINK_TTL, OpenNoteDeposit, ParkEntry, TokenCap, check_ecdsa_signature, claim_message,
        commitment_for, refund_hash_for, refund_message,
    };

    #[storage]
    struct Storage {
        privacy_contract: ContractAddress,
        commitments: Map<felt252, CommitmentEntry>,
        // refund_hash -> commitment_hash, so a refund key finds its link.
        refunds: Map<felt252, felt252>,
        // Parked, unsettled amount per token. Deposits must be backed by
        // tokens actually received on top of this.
        reserved: Map<ContractAddress, u128>,
        max_amount: Map<ContractAddress, u128>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        Parked: Parked,
        Claimed: Claimed,
        Refunded: Refunded,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Parked {
        #[key]
        pub commitment_hash: felt252,
        pub token: ContractAddress,
        pub amount: u128,
        pub expires_at: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Claimed {
        #[key]
        pub commitment_hash: felt252,
        pub recipient: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Refunded {
        #[key]
        pub commitment_hash: felt252,
        pub recipient: ContractAddress,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState, privacy_contract: ContractAddress, caps: Span<TokenCap>,
    ) {
        assert(privacy_contract.into() != 0, 'ZERO_PRIVACY_CONTRACT');
        assert(caps.len() != 0, 'NO_TOKENS');
        self.privacy_contract.write(privacy_contract);
        for cap in caps {
            let TokenCap { token, max_amount } = *cap;
            assert(token.into() != 0, 'ZERO_TOKEN');
            assert(max_amount != 0, 'ZERO_CAP');
            self.max_amount.write(token, max_amount);
        }
    }

    #[abi(embed_v0)]
    impl ClaimEscrowImpl of super::IClaimEscrow<ContractState> {
        fn privacy_invoke(
            ref self: ContractState, token: ContractAddress, entries: Span<ParkEntry>,
        ) -> Span<OpenNoteDeposit> {
            assert(get_caller_address() == self.privacy_contract.read(), 'CALLER_NOT_PRIVACY');
            self.park(token, entries);
            array![].span()
        }

        fn claim(ref self: ContractState, claim_key: felt252, signature: KeySignature) -> u128 {
            let recipient = get_caller_address();
            let commitment_hash = commitment_for(claim_key);
            let entry = self.commitments.read(commitment_hash);
            assert(entry.token.into() != 0, 'COMMITMENT_NOT_FOUND');
            assert(get_block_timestamp() < entry.expires_at, 'LINK_EXPIRED');
            let message = claim_message(
                get_tx_info().chain_id, get_contract_address(), commitment_hash, recipient,
            );
            assert(
                check_ecdsa_signature(message, claim_key, signature.r, signature.s),
                'BAD_CLAIM_SIGNATURE',
            );
            self.settle(commitment_hash, entry, recipient);
            self.emit(Claimed { commitment_hash, recipient });
            entry.amount
        }

        fn refund(ref self: ContractState, refund_key: felt252, signature: KeySignature) -> u128 {
            let recipient = get_caller_address();
            let commitment_hash = self.refunds.read(refund_hash_for(refund_key));
            assert(commitment_hash != 0, 'REFUND_NOT_FOUND');
            let entry = self.commitments.read(commitment_hash);
            assert(get_block_timestamp() >= entry.expires_at, 'LINK_NOT_EXPIRED');
            let message = refund_message(
                get_tx_info().chain_id, get_contract_address(), commitment_hash, recipient,
            );
            assert(
                check_ecdsa_signature(message, refund_key, signature.r, signature.s),
                'BAD_REFUND_SIGNATURE',
            );
            self.settle(commitment_hash, entry, recipient);
            self.emit(Refunded { commitment_hash, recipient });
            entry.amount
        }

        fn get_commitment(self: @ContractState, commitment_hash: felt252) -> CommitmentEntry {
            self.commitments.read(commitment_hash)
        }

        fn reserved(self: @ContractState, token: ContractAddress) -> u128 {
            self.reserved.read(token)
        }

        fn max_amount(self: @ContractState, token: ContractAddress) -> u128 {
            self.max_amount.read(token)
        }

        fn privacy_contract(self: @ContractState) -> ContractAddress {
            self.privacy_contract.read()
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn park(ref self: ContractState, token: ContractAddress, entries: Span<ParkEntry>) {
            let cap = self.max_amount.read(token);
            assert(cap != 0, 'TOKEN_NOT_ACCEPTED');
            assert(entries.len() != 0, 'NO_ENTRIES');
            let now = get_block_timestamp();
            let mut total: u128 = 0;
            for entry in entries {
                let ParkEntry { commitment_hash, refund_hash, amount, expires_at } = *entry;
                assert(commitment_hash != 0, 'ZERO_COMMITMENT_HASH');
                assert(refund_hash != 0, 'ZERO_REFUND_HASH');
                assert(amount != 0, 'ZERO_AMOUNT');
                assert(amount <= cap, 'ABOVE_LINK_CAP');
                assert(expires_at > now, 'EXPIRY_IN_PAST');
                assert(expires_at - now <= MAX_LINK_TTL, 'EXPIRY_TOO_FAR');
                assert(
                    self.commitments.read(commitment_hash).token.into() == 0, 'COMMITMENT_EXISTS',
                );
                assert(self.refunds.read(refund_hash) == 0, 'REFUND_HASH_EXISTS');
                self
                    .commitments
                    .write(
                        commitment_hash,
                        CommitmentEntry { token, amount, expires_at, refund_hash, claimed: false },
                    );
                self.refunds.write(refund_hash, commitment_hash);
                self.emit(Parked { commitment_hash, token, amount, expires_at });
                total += amount;
            }

            // The pool withdrew the tokens here earlier in this transaction;
            // refuse to record more than was actually received.
            let reserved = self.reserved.read(token) + total;
            let balance = IERC20MinimalDispatcher { contract_address: token }
                .balance_of(get_contract_address());
            assert(balance >= reserved.into(), 'DEPOSIT_NOT_RECEIVED');
            self.reserved.write(token, reserved);
        }

        fn settle(
            ref self: ContractState,
            commitment_hash: felt252,
            entry: CommitmentEntry,
            recipient: ContractAddress,
        ) {
            assert(!entry.claimed, 'ALREADY_CLAIMED');
            // Effects before the token call.
            self.commitments.write(commitment_hash, CommitmentEntry { claimed: true, ..entry });
            self.reserved.write(entry.token, self.reserved.read(entry.token) - entry.amount);
            let sent = IERC20MinimalDispatcher { contract_address: entry.token }
                .transfer(recipient, entry.amount.into());
            assert(sent, 'TRANSFER_FAILED');
        }
    }
}
