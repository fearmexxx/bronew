use starknet::syscalls::deploy_syscall;
use starknet::testing::{set_block_timestamp, set_contract_address};
use starknet::{ContractAddress, SyscallResultTrait};
use crate::claim_escrow::{
    ClaimEscrow, CommitmentEntry, EscrowOperation, IClaimEscrowDispatcher,
    IClaimEscrowDispatcherTrait, MAX_LINK_TTL, OpenNoteDeposit, ParkEntry, TokenCap, commitment_for,
    refund_hash_for,
};

#[starknet::interface]
trait IMockToken<TContractState> {
    fn mint(ref self: TContractState, to: ContractAddress, amount: u256);
    fn balance_of(self: @TContractState, account: ContractAddress) -> u256;
    fn approve(ref self: TContractState, spender: ContractAddress, amount: u256) -> bool;
    fn allowance(self: @TContractState, owner: ContractAddress, spender: ContractAddress) -> u256;
}

#[starknet::contract]
mod MockToken {
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess};
    use starknet::{ContractAddress, get_caller_address};

    #[storage]
    struct Storage {
        balances: Map<ContractAddress, u256>,
        allowances: Map<(ContractAddress, ContractAddress), u256>,
    }

    #[abi(embed_v0)]
    impl MockTokenImpl of super::IMockToken<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u256) {
            self.balances.write(to, self.balances.read(to) + amount);
        }
        fn balance_of(self: @ContractState, account: ContractAddress) -> u256 {
            self.balances.read(account)
        }
        fn approve(ref self: ContractState, spender: ContractAddress, amount: u256) -> bool {
            self.allowances.write((get_caller_address(), spender), amount);
            true
        }
        fn allowance(
            self: @ContractState, owner: ContractAddress, spender: ContractAddress,
        ) -> u256 {
            self.allowances.read((owner, spender))
        }
    }
}

fn pool() -> ContractAddress {
    'POOL'.try_into().unwrap()
}

const NOW: u64 = 1_000_000;
const EXPIRES: u64 = NOW + 86400;
const CAP: u128 = 100;

fn setup() -> (IClaimEscrowDispatcher, IMockTokenDispatcher) {
    let (token, _) = deploy_syscall(
        MockToken::TEST_CLASS_HASH.try_into().unwrap(), 1, array![].span(), false,
    )
        .unwrap_syscall();
    let mut calldata = array![pool().into()];
    array![TokenCap { token, max_amount: CAP }].span().serialize(ref calldata);
    let (escrow, _) = deploy_syscall(
        ClaimEscrow::TEST_CLASS_HASH.try_into().unwrap(), 0, calldata.span(), false,
    )
        .unwrap_syscall();
    set_contract_address(pool());
    set_block_timestamp(NOW);
    (
        IClaimEscrowDispatcher { contract_address: escrow },
        IMockTokenDispatcher { contract_address: token },
    )
}

fn zero() -> ContractAddress {
    0.try_into().unwrap()
}

fn link(secret: felt252, amount: u128) -> ParkEntry {
    ParkEntry {
        commitment_hash: commitment_for(secret),
        refund_hash: refund_hash_for(secret + 1000),
        amount,
        expires_at: EXPIRES,
    }
}

fn deposit(escrow: IClaimEscrowDispatcher, token: IMockTokenDispatcher, entries: Array<ParkEntry>) {
    escrow.privacy_invoke(EscrowOperation::Deposit, token.contract_address, entries.span(), 0, 0);
}

fn park(
    escrow: IClaimEscrowDispatcher, token: IMockTokenDispatcher, secret: felt252, amount: u128,
) {
    token.mint(escrow.contract_address, amount.into());
    deposit(escrow, token, array![link(secret, amount)]);
}

fn claim(escrow: IClaimEscrowDispatcher, secret: felt252) -> Span<OpenNoteDeposit> {
    escrow.privacy_invoke(EscrowOperation::Claim, zero(), array![].span(), secret, 'NOTE')
}

fn refund(escrow: IClaimEscrowDispatcher, refund_secret: felt252) -> Span<OpenNoteDeposit> {
    escrow.privacy_invoke(EscrowOperation::Refund, zero(), array![].span(), refund_secret, 'NOTE')
}

#[test]
fn hashes_match_the_client() {
    // Same vectors as client1 claimLinks.test.ts:
    // computePoseidonHashOnElements([encodeShortString(TAG), secret]).
    assert_eq!(
        commitment_for(0x1234), 0x3404fb2346a6b866786aa419878e3fce22974461061a7ddef9c21e0e9de22b0,
    );
    assert_eq!(
        refund_hash_for(0x5678), 0x5fc25a23566ff8338c49ade3c2234267c66968edd7805775983ba7739151bdb,
    );
}

#[test]
fn deposit_parks_funds_and_returns_no_notes() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    let notes = escrow
        .privacy_invoke(
            EscrowOperation::Deposit, token.contract_address, array![link(7, 25)].span(), 0, 0,
        );
    assert_eq!(notes.len(), 0);
    assert_eq!(
        escrow.get_commitment(commitment_for(7)),
        CommitmentEntry {
            token: token.contract_address,
            amount: 25,
            expires_at: EXPIRES,
            refund_hash: refund_hash_for(1007),
            claimed: false,
        },
    );
    assert_eq!(escrow.reserved(token.contract_address), 25);
    assert_eq!(escrow.max_amount(token.contract_address), CAP);
}

#[test]
fn claim_credits_the_open_note_and_approves_the_pool() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    assert_eq!(
        claim(escrow, 7),
        array![OpenNoteDeposit { note_id: 'NOTE', token: token.contract_address, amount: 25 }]
            .span(),
    );
    assert_eq!(token.allowance(escrow.contract_address, pool()), 25);
    assert!(escrow.get_commitment(commitment_for(7)).claimed);
    assert_eq!(escrow.reserved(token.contract_address), 0);
}

#[test]
#[should_panic(expected: ('ALREADY_CLAIMED', 'ENTRYPOINT_FAILED'))]
fn claim_twice_fails() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    claim(escrow, 7);
    claim(escrow, 7);
}

#[test]
#[should_panic(expected: ('COMMITMENT_NOT_FOUND', 'ENTRYPOINT_FAILED'))]
fn claim_with_wrong_secret_fails() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    claim(escrow, 8);
}

#[test]
#[should_panic(expected: ('ZERO_NOTE_ID', 'ENTRYPOINT_FAILED'))]
fn claim_needs_a_note() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    escrow.privacy_invoke(EscrowOperation::Claim, zero(), array![].span(), 7, 0);
}

#[test]
#[should_panic(expected: ('LINK_EXPIRED', 'ENTRYPOINT_FAILED'))]
fn claim_after_expiry_fails() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    set_block_timestamp(EXPIRES);
    claim(escrow, 7);
}

#[test]
fn refund_after_expiry_returns_the_amount() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    set_block_timestamp(EXPIRES);
    assert_eq!(
        refund(escrow, 1007),
        array![OpenNoteDeposit { note_id: 'NOTE', token: token.contract_address, amount: 25 }]
            .span(),
    );
    assert!(escrow.get_commitment(commitment_for(7)).claimed);
    assert_eq!(escrow.reserved(token.contract_address), 0);
}

#[test]
#[should_panic(expected: ('LINK_NOT_EXPIRED', 'ENTRYPOINT_FAILED'))]
fn refund_before_expiry_fails() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    refund(escrow, 1007);
}

#[test]
#[should_panic(expected: ('REFUND_NOT_FOUND', 'ENTRYPOINT_FAILED'))]
fn the_claim_secret_cannot_refund() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    set_block_timestamp(EXPIRES);
    refund(escrow, 7);
}

#[test]
#[should_panic(expected: ('ALREADY_CLAIMED', 'ENTRYPOINT_FAILED'))]
fn a_claimed_link_cannot_be_refunded() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    claim(escrow, 7);
    set_block_timestamp(EXPIRES);
    refund(escrow, 1007);
}

#[test]
#[should_panic(expected: ('DEPOSIT_NOT_RECEIVED', 'ENTRYPOINT_FAILED'))]
fn deposit_without_tokens_fails() {
    let (escrow, token) = setup();
    deposit(escrow, token, array![link(7, 25)]);
}

#[test]
#[should_panic(expected: ('DEPOSIT_NOT_RECEIVED', 'ENTRYPOINT_FAILED'))]
fn parked_tokens_cannot_back_a_second_deposit() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    deposit(escrow, token, array![link(8, 25)]);
}

#[test]
#[should_panic(expected: ('COMMITMENT_EXISTS', 'ENTRYPOINT_FAILED'))]
fn duplicate_commitment_fails() {
    let (escrow, token) = setup();
    park(escrow, token, 7, 25);
    park(escrow, token, 7, 25);
}

#[test]
#[should_panic(expected: ('REFUND_HASH_EXISTS', 'ENTRYPOINT_FAILED'))]
fn duplicate_refund_hash_fails() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 50);
    deposit(
        escrow,
        token,
        array![link(7, 25), ParkEntry { commitment_hash: commitment_for(8), ..link(7, 25) }],
    );
}

#[test]
#[should_panic(expected: ('TOKEN_NOT_ACCEPTED', 'ENTRYPOINT_FAILED'))]
fn unlisted_tokens_are_refused() {
    let (escrow, _) = setup();
    escrow
        .privacy_invoke(
            EscrowOperation::Deposit, 'OTHER'.try_into().unwrap(), array![link(7, 25)].span(), 0, 0,
        );
}

#[test]
#[should_panic(expected: ('ABOVE_LINK_CAP', 'ENTRYPOINT_FAILED'))]
fn amounts_above_the_cap_are_refused() {
    let (escrow, token) = setup();
    park(escrow, token, 7, CAP + 1);
}

#[test]
#[should_panic(expected: ('EXPIRY_IN_PAST', 'ENTRYPOINT_FAILED'))]
fn expiry_must_be_in_the_future() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    deposit(escrow, token, array![ParkEntry { expires_at: NOW, ..link(7, 25) }]);
}

#[test]
#[should_panic(expected: ('EXPIRY_TOO_FAR', 'ENTRYPOINT_FAILED'))]
fn expiry_is_bounded() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    deposit(escrow, token, array![ParkEntry { expires_at: NOW + MAX_LINK_TTL + 1, ..link(7, 25) }]);
}

#[test]
#[should_panic(expected: ('CALLER_NOT_PRIVACY', 'ENTRYPOINT_FAILED'))]
fn only_the_pool_can_call() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    set_contract_address('STRANGER'.try_into().unwrap());
    deposit(escrow, token, array![link(7, 25)]);
}

#[test]
fn one_deposit_parks_many_claim_links() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 30);
    deposit(escrow, token, array![link(1, 10), link(2, 20)]);
    assert_eq!(escrow.reserved(token.contract_address), 30);
    assert_eq!(
        *claim(escrow, 2).at(0),
        OpenNoteDeposit { note_id: 'NOTE', token: token.contract_address, amount: 20 },
    );
    assert_eq!(escrow.reserved(token.contract_address), 10);
}

#[test]
#[should_panic(expected: ('DEPOSIT_NOT_RECEIVED', 'ENTRYPOINT_FAILED'))]
fn many_links_need_the_full_total() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 29);
    deposit(escrow, token, array![link(1, 10), link(2, 20)]);
}
