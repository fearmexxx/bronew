//! Claim-link escrow helper for the STRK20 privacy pool (v2).
//!
//! A payer privately withdraws tokens to this helper and parks each amount
//! under `poseidon(CLAIM_TAG, secret)`, one secret per claim link. Whoever
//! holds a secret (the recipient, or the payer cancelling) claims it into an
//! open note in the pool, so neither the payer nor the claimer is linked to
//! the parked amount on-chain.
//!
//! v2 adds limits: every link expires, after which only the payer's separate
//! refund secret (`poseidon(REFUND_TAG, refund_secret)`) can take the amount
//! back; only tokens fixed at deployment can be parked, each with a per-link
//! cap. There is no owner and nothing to upgrade.
//!
//! The pool calls `privacy_invoke` with the invoke action's calldata:
//! `[operation, token, entries_len, (commitment_hash, refund_hash, amount, expires_at)*, secret,
//! note_id]`. Deposit (operation 0) parks every entry of `token` at once,
//! because the pool allows one external invoke per transaction; Claim
//! (operation 1) and Refund (operation 2) use only `secret` and `note_id`.

use core::poseidon::poseidon_hash_span;
use starknet::ContractAddress;

pub const CLAIM_TAG: felt252 = 'BROTHER_CLAIM:V2';
pub const REFUND_TAG: felt252 = 'BROTHER_REFUND:V2';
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

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub enum EscrowOperation {
    Deposit,
    Claim,
    Refund,
}

pub fn commitment_for(secret: felt252) -> felt252 {
    poseidon_hash_span(array![CLAIM_TAG, secret].span())
}

pub fn refund_hash_for(refund_secret: felt252) -> felt252 {
    poseidon_hash_span(array![REFUND_TAG, refund_secret].span())
}

#[starknet::interface]
pub trait IClaimEscrow<TContractState> {
    fn privacy_invoke(
        ref self: TContractState,
        operation: EscrowOperation,
        token: ContractAddress,
        entries: Span<ParkEntry>,
        secret: felt252,
        note_id: felt252,
    ) -> Span<OpenNoteDeposit>;
    fn get_commitment(self: @TContractState, commitment_hash: felt252) -> CommitmentEntry;
    fn reserved(self: @TContractState, token: ContractAddress) -> u128;
    /// Largest amount one link may park for `token`; 0 means the token is not accepted.
    fn max_amount(self: @TContractState, token: ContractAddress) -> u128;
    fn privacy_contract(self: @TContractState) -> ContractAddress;
}

#[starknet::interface]
pub trait IERC20Minimal<TContractState> {
    fn balance_of(self: @TContractState, account: ContractAddress) -> u256;
    fn approve(ref self: TContractState, spender: ContractAddress, amount: u256) -> bool;
}

#[starknet::contract]
pub mod ClaimEscrow {
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address, get_contract_address};
    use super::{
        CommitmentEntry, EscrowOperation, IERC20MinimalDispatcher, IERC20MinimalDispatcherTrait,
        MAX_LINK_TTL, OpenNoteDeposit, ParkEntry, TokenCap, commitment_for, refund_hash_for,
    };

    #[storage]
    struct Storage {
        privacy_contract: ContractAddress,
        commitments: Map<felt252, CommitmentEntry>,
        // refund_hash -> commitment_hash, so a refund secret finds its link.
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
    }

    #[derive(Drop, starknet::Event)]
    pub struct Refunded {
        #[key]
        pub commitment_hash: felt252,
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
            ref self: ContractState,
            operation: EscrowOperation,
            token: ContractAddress,
            entries: Span<ParkEntry>,
            secret: felt252,
            note_id: felt252,
        ) -> Span<OpenNoteDeposit> {
            assert(get_caller_address() == self.privacy_contract.read(), 'CALLER_NOT_PRIVACY');
            match operation {
                EscrowOperation::Deposit => {
                    self.park(token, entries);
                    array![].span()
                },
                EscrowOperation::Claim => array![self.claim(secret, note_id)].span(),
                EscrowOperation::Refund => array![self.refund(secret, note_id)].span(),
            }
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

        fn claim(ref self: ContractState, secret: felt252, note_id: felt252) -> OpenNoteDeposit {
            let commitment_hash = commitment_for(secret);
            let entry = self.commitments.read(commitment_hash);
            assert(entry.token.into() != 0, 'COMMITMENT_NOT_FOUND');
            assert(get_block_timestamp() < entry.expires_at, 'LINK_EXPIRED');
            let deposit = self.settle(commitment_hash, entry, note_id);
            self.emit(Claimed { commitment_hash });
            deposit
        }

        fn refund(
            ref self: ContractState, refund_secret: felt252, note_id: felt252,
        ) -> OpenNoteDeposit {
            let commitment_hash = self.refunds.read(refund_hash_for(refund_secret));
            assert(commitment_hash != 0, 'REFUND_NOT_FOUND');
            let entry = self.commitments.read(commitment_hash);
            assert(get_block_timestamp() >= entry.expires_at, 'LINK_NOT_EXPIRED');
            let deposit = self.settle(commitment_hash, entry, note_id);
            self.emit(Refunded { commitment_hash });
            deposit
        }

        fn settle(
            ref self: ContractState,
            commitment_hash: felt252,
            entry: CommitmentEntry,
            note_id: felt252,
        ) -> OpenNoteDeposit {
            assert(note_id != 0, 'ZERO_NOTE_ID');
            assert(!entry.claimed, 'ALREADY_CLAIMED');
            self.commitments.write(commitment_hash, CommitmentEntry { claimed: true, ..entry });
            self.reserved.write(entry.token, self.reserved.read(entry.token) - entry.amount);
            // The pool pulls the tokens into the caller's open note.
            IERC20MinimalDispatcher { contract_address: entry.token }
                .approve(self.privacy_contract.read(), entry.amount.into());
            OpenNoteDeposit { note_id, token: entry.token, amount: entry.amount }
        }
    }
}
