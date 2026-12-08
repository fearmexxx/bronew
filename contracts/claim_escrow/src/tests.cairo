use core::ec::{EcPoint, EcPointTrait, NonZeroEcPoint, stark_curve};
use core::ecdsa::check_ecdsa_signature;
use core::math::{u256_inv_mod, u256_mul_mod_n};
use starknet::syscalls::deploy_syscall;
use starknet::testing::{set_block_timestamp, set_chain_id, set_contract_address};
use starknet::{ContractAddress, SyscallResultTrait};
use crate::claim_escrow::{
    ClaimEscrow, CommitmentEntry, IClaimEscrowDispatcher, IClaimEscrowDispatcherTrait, KeySignature,
    MAX_LINK_TTL, ParkEntry, TokenCap, claim_message, commitment_for, refund_hash_for,
    refund_message,
};

#[starknet::interface]
trait IMockToken<TContractState> {
    fn mint(ref self: TContractState, to: ContractAddress, amount: u256);
    fn balance_of(self: @TContractState, account: ContractAddress) -> u256;
    fn transfer(ref self: TContractState, recipient: ContractAddress, amount: u256) -> bool;
}

#[starknet::contract]
mod MockToken {
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess};
    use starknet::{ContractAddress, get_caller_address};

    #[storage]
    struct Storage {
        balances: Map<ContractAddress, u256>,
    }

    #[abi(embed_v0)]
    impl MockTokenImpl of super::IMockToken<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u256) {
            self.balances.write(to, self.balances.read(to) + amount);
        }
        fn balance_of(self: @ContractState, account: ContractAddress) -> u256 {
            self.balances.read(account)
        }
        fn transfer(ref self: ContractState, recipient: ContractAddress, amount: u256) -> bool {
            let sender = get_caller_address();
            let balance = self.balances.read(sender);
            assert(balance >= amount, 'INSUFFICIENT_BALANCE');
            self.balances.write(sender, balance - amount);
            self.balances.write(recipient, self.balances.read(recipient) + amount);
            true
        }
    }
}

// ---------------------------------------------------------------------------
// Test-only Stark ECDSA signer, so the tests sign for whatever escrow address
// and caller they run with. Not constant time; never use outside tests.

fn stark_key(private_key: felt252) -> felt252 {
    let generator: EcPoint = EcPointTrait::new(stark_curve::GEN_X, stark_curve::GEN_Y).unwrap();
    let point: NonZeroEcPoint = generator.mul(private_key).try_into().unwrap();
    let (x, _) = point.coordinates();
    x
}

fn sign(message: felt252, private_key: felt252) -> KeySignature {
    let order: u256 = stark_curve::ORDER.into();
    let n: NonZero<u256> = order.try_into().unwrap();
    // A fixed but message-dependent nonce is fine for tests.
    let k = core::poseidon::poseidon_hash_span(array!['NONCE', message, private_key].span());
    let k_mod: u256 = k.into() % order;
    let r = stark_key(k_mod.try_into().unwrap());
    let sum = (message.into() % order
        + u256_mul_mod_n(r.into() % order, private_key.into(), n)) % order;
    let k_inv: u256 = u256_inv_mod(k_mod, n).unwrap().into();
    let s = u256_mul_mod_n(sum, k_inv, n);
    KeySignature { r, s: s.try_into().unwrap() }
}

// ---------------------------------------------------------------------------

fn pool() -> ContractAddress {
    'POOL'.try_into().unwrap()
}

/// The claimer's shadow account: where a claim pays out.
fn shadow() -> ContractAddress {
    'SHADOW'.try_into().unwrap()
}

fn attacker() -> ContractAddress {
    'ATTACKER'.try_into().unwrap()
}

fn payer() -> ContractAddress {
    'PAYER_SHADOW'.try_into().unwrap()
}

const CHAIN: felt252 = 'SN_SEPOLIA';
const NOW: u64 = 1_000_000;
const EXPIRES: u64 = NOW + 86400;
const CAP: u128 = 100;
// Link keys: the claim key is the link's private key, the refund key the payer's.
const KEY: felt252 = 7;
const REFUND_KEY: felt252 = 1007;

fn setup() -> (IClaimEscrowDispatcher, IMockTokenDispatcher) {
    set_chain_id(CHAIN);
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

fn link(key: felt252, refund_key: felt252, amount: u128) -> ParkEntry {
    ParkEntry {
        commitment_hash: commitment_for(stark_key(key)),
        refund_hash: refund_hash_for(stark_key(refund_key)),
        amount,
        expires_at: EXPIRES,
    }
}

fn deposit(escrow: IClaimEscrowDispatcher, token: IMockTokenDispatcher, entries: Array<ParkEntry>) {
    set_contract_address(pool());
    escrow.privacy_invoke(token.contract_address, entries.span());
}

fn park(escrow: IClaimEscrowDispatcher, token: IMockTokenDispatcher, key: felt252, amount: u128) {
    token.mint(escrow.contract_address, amount.into());
    deposit(escrow, token, array![link(key, key + 1000, amount)]);
}

fn claim_signature(
    escrow: IClaimEscrowDispatcher, key: felt252, recipient: ContractAddress,
) -> KeySignature {
    let message = claim_message(
        CHAIN, escrow.contract_address, commitment_for(stark_key(key)), recipient,
    );
    sign(message, key)
}

fn refund_signature(
    escrow: IClaimEscrowDispatcher, key: felt252, refund_key: felt252, recipient: ContractAddress,
) -> KeySignature {
    let message = refund_message(
        CHAIN, escrow.contract_address, commitment_for(stark_key(key)), recipient,
    );
    sign(message, refund_key)
}

/// Claims `key`'s link from `caller` with a signature over `caller`.
fn claim_as(escrow: IClaimEscrowDispatcher, key: felt252, caller: ContractAddress) -> u128 {
    let signature = claim_signature(escrow, key, caller);
    set_contract_address(caller);
    escrow.claim(stark_key(key), signature)
}

fn refund_as(
    escrow: IClaimEscrowDispatcher, key: felt252, refund_key: felt252, caller: ContractAddress,
) -> u128 {
    let signature = refund_signature(escrow, key, refund_key, caller);
    set_contract_address(caller);
    escrow.refund(stark_key(refund_key), signature)
}

#[test]
fn hashes_and_signatures_match_the_client() {
    // Same vectors as client1 claimLinks.test.ts (starknet.js getStarkKey,
    // computePoseidonHashOnElements and ec.starkCurve.sign).
    let claim_key = stark_key(0x1234);
    assert_eq!(claim_key, 0x26da8d11938b76025862be14fdb8b28438827f73e75e86f7bfa38b196951fa7);
    assert_eq!(
        stark_key(0x5678), 0x2fc9978e4a968de7ece81e58f678bc77946375f08d41f2a865f2671e1e21197,
    );
    let commitment = commitment_for(claim_key);
    assert_eq!(commitment, 0x4f50c4bffc029c9894ae85eab845aa204009eb7ccbd6760de20aa2f81f9f5c1);
    assert_eq!(
        refund_hash_for(stark_key(0x5678)),
        0x13cf62ac1e58a8b747f6d86215e2c01859e7b66222c3d128d39d5b626edd698,
    );
    let escrow: ContractAddress = 0xe5c.try_into().unwrap();
    let recipient: ContractAddress = 0xabc.try_into().unwrap();
    let message = claim_message(CHAIN, escrow, commitment, recipient);
    assert_eq!(message, 0x17bd6bb0cd83bc4a6c4efc707b3142d089b22daa438200537d0ecbf1e7a5eee);
    assert_eq!(
        refund_message(CHAIN, escrow, commitment, recipient),
        0x7e4165825355bc476dd3a94b12707cf6523bab57cf84f6614e5f8a129bf0498,
    );
    // A signature made by starknet.js verifies here.
    assert!(
        check_ecdsa_signature(
            message,
            claim_key,
            0x53da3325b5fb42f422ebf328e9fb7384acf8b0150c72f1313093313002b758e,
            0xc3d28e2ee065929c158fe2df96aa07bdd24ec47eb746bfaf5d92a0c05c719a,
        ),
    );
    // And the test signer agrees with the verifier.
    let ours = sign(message, 0x1234);
    assert!(check_ecdsa_signature(message, claim_key, ours.r, ours.s));
}

#[test]
fn deposit_parks_funds_and_returns_no_notes() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    let notes = escrow
        .privacy_invoke(token.contract_address, array![link(KEY, REFUND_KEY, 25)].span());
    assert_eq!(notes.len(), 0);
    assert_eq!(
        escrow.get_commitment(commitment_for(stark_key(KEY))),
        CommitmentEntry {
            token: token.contract_address,
            amount: 25,
            expires_at: EXPIRES,
            refund_hash: refund_hash_for(stark_key(REFUND_KEY)),
            claimed: false,
        },
    );
    assert_eq!(escrow.reserved(token.contract_address), 25);
    assert_eq!(escrow.max_amount(token.contract_address), CAP);
}

#[test]
fn claim_pays_the_signed_caller() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    assert_eq!(claim_as(escrow, KEY, shadow()), 25);
    assert_eq!(token.balance_of(shadow()), 25);
    assert_eq!(token.balance_of(escrow.contract_address), 0);
    assert!(escrow.get_commitment(commitment_for(stark_key(KEY))).claimed);
    assert_eq!(escrow.reserved(token.contract_address), 0);
}

/// The front-running case: an attacker copies a pending claim (claim key and
/// signature) and sends it from their own account first.
#[test]
#[should_panic(expected: ('BAD_CLAIM_SIGNATURE', 'ENTRYPOINT_FAILED'))]
fn a_copied_claim_fails_from_another_caller() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    let signature = claim_signature(escrow, KEY, shadow());
    set_contract_address(attacker());
    escrow.claim(stark_key(KEY), signature);
}

#[test]
fn the_real_claim_still_succeeds_after_a_copied_one_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    let signature = claim_signature(escrow, KEY, shadow());
    // Reverted attempts leave no state behind, so only the honest call is run.
    set_contract_address(shadow());
    assert_eq!(escrow.claim(stark_key(KEY), signature), 25);
    assert_eq!(token.balance_of(attacker()), 0);
    assert_eq!(token.balance_of(shadow()), 25);
}

#[test]
#[should_panic(expected: ('BAD_CLAIM_SIGNATURE', 'ENTRYPOINT_FAILED'))]
fn a_signature_from_another_chain_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    let message = claim_message(
        'SN_MAIN', escrow.contract_address, commitment_for(stark_key(KEY)), shadow(),
    );
    let signature = sign(message, KEY);
    set_contract_address(shadow());
    escrow.claim(stark_key(KEY), signature);
}

#[test]
#[should_panic(expected: ('BAD_CLAIM_SIGNATURE', 'ENTRYPOINT_FAILED'))]
fn a_signature_by_another_key_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    let message = claim_message(
        CHAIN, escrow.contract_address, commitment_for(stark_key(KEY)), shadow(),
    );
    let signature = sign(message, 8);
    set_contract_address(shadow());
    escrow.claim(stark_key(KEY), signature);
}

#[test]
#[should_panic(expected: ('BAD_CLAIM_SIGNATURE', 'ENTRYPOINT_FAILED'))]
fn a_refund_signature_cannot_claim() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    // Same key, same recipient, but signed under the refund domain.
    let message = refund_message(
        CHAIN, escrow.contract_address, commitment_for(stark_key(KEY)), shadow(),
    );
    let signature = sign(message, KEY);
    set_contract_address(shadow());
    escrow.claim(stark_key(KEY), signature);
}

#[test]
#[should_panic(expected: ('ALREADY_CLAIMED', 'ENTRYPOINT_FAILED'))]
fn claim_twice_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    claim_as(escrow, KEY, shadow());
    claim_as(escrow, KEY, shadow());
}

#[test]
#[should_panic(expected: ('COMMITMENT_NOT_FOUND', 'ENTRYPOINT_FAILED'))]
fn claim_with_wrong_key_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    claim_as(escrow, 8, shadow());
}

#[test]
#[should_panic(expected: ('LINK_EXPIRED', 'ENTRYPOINT_FAILED'))]
fn claim_after_expiry_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    set_block_timestamp(EXPIRES);
    claim_as(escrow, KEY, shadow());
}

#[test]
fn refund_after_expiry_pays_the_signed_caller() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    set_block_timestamp(EXPIRES);
    assert_eq!(refund_as(escrow, KEY, REFUND_KEY, payer()), 25);
    assert_eq!(token.balance_of(payer()), 25);
    assert!(escrow.get_commitment(commitment_for(stark_key(KEY))).claimed);
    assert_eq!(escrow.reserved(token.contract_address), 0);
}

#[test]
#[should_panic(expected: ('BAD_REFUND_SIGNATURE', 'ENTRYPOINT_FAILED'))]
fn a_copied_refund_fails_from_another_caller() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    set_block_timestamp(EXPIRES);
    let signature = refund_signature(escrow, KEY, REFUND_KEY, payer());
    set_contract_address(attacker());
    escrow.refund(stark_key(REFUND_KEY), signature);
}

#[test]
#[should_panic(expected: ('LINK_NOT_EXPIRED', 'ENTRYPOINT_FAILED'))]
fn refund_before_expiry_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    refund_as(escrow, KEY, REFUND_KEY, payer());
}

#[test]
#[should_panic(expected: ('REFUND_NOT_FOUND', 'ENTRYPOINT_FAILED'))]
fn the_claim_key_cannot_refund() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    set_block_timestamp(EXPIRES);
    refund_as(escrow, KEY, KEY, payer());
}

#[test]
#[should_panic(expected: ('ALREADY_CLAIMED', 'ENTRYPOINT_FAILED'))]
fn a_claimed_link_cannot_be_refunded() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    claim_as(escrow, KEY, shadow());
    set_block_timestamp(EXPIRES);
    refund_as(escrow, KEY, REFUND_KEY, payer());
}

#[test]
#[should_panic(expected: ('DEPOSIT_NOT_RECEIVED', 'ENTRYPOINT_FAILED'))]
fn deposit_without_tokens_fails() {
    let (escrow, token) = setup();
    deposit(escrow, token, array![link(KEY, REFUND_KEY, 25)]);
}

#[test]
#[should_panic(expected: ('DEPOSIT_NOT_RECEIVED', 'ENTRYPOINT_FAILED'))]
fn parked_tokens_cannot_back_a_second_deposit() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    deposit(escrow, token, array![link(8, 1008, 25)]);
}

#[test]
#[should_panic(expected: ('COMMITMENT_EXISTS', 'ENTRYPOINT_FAILED'))]
fn duplicate_commitment_fails() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, 25);
    token.mint(escrow.contract_address, 25);
    deposit(escrow, token, array![link(KEY, 2000, 25)]);
}

#[test]
#[should_panic(expected: ('REFUND_HASH_EXISTS', 'ENTRYPOINT_FAILED'))]
fn duplicate_refund_hash_fails() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 50);
    deposit(escrow, token, array![link(KEY, REFUND_KEY, 25), link(8, REFUND_KEY, 25)]);
}

#[test]
#[should_panic(expected: ('TOKEN_NOT_ACCEPTED', 'ENTRYPOINT_FAILED'))]
fn unlisted_tokens_are_refused() {
    let (escrow, _) = setup();
    escrow.privacy_invoke('OTHER'.try_into().unwrap(), array![link(KEY, REFUND_KEY, 25)].span());
}

#[test]
#[should_panic(expected: ('ABOVE_LINK_CAP', 'ENTRYPOINT_FAILED'))]
fn amounts_above_the_cap_are_refused() {
    let (escrow, token) = setup();
    park(escrow, token, KEY, CAP + 1);
}

#[test]
#[should_panic(expected: ('EXPIRY_IN_PAST', 'ENTRYPOINT_FAILED'))]
fn expiry_must_be_in_the_future() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    deposit(escrow, token, array![ParkEntry { expires_at: NOW, ..link(KEY, REFUND_KEY, 25) }]);
}

#[test]
#[should_panic(expected: ('EXPIRY_TOO_FAR', 'ENTRYPOINT_FAILED'))]
fn expiry_is_bounded() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    deposit(
        escrow,
        token,
        array![ParkEntry { expires_at: NOW + MAX_LINK_TTL + 1, ..link(KEY, REFUND_KEY, 25) }],
    );
}

#[test]
#[should_panic(expected: ('CALLER_NOT_PRIVACY', 'ENTRYPOINT_FAILED'))]
fn only_the_pool_can_deposit() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 25);
    set_contract_address('STRANGER'.try_into().unwrap());
    escrow.privacy_invoke(token.contract_address, array![link(KEY, REFUND_KEY, 25)].span());
}

#[test]
fn one_deposit_parks_many_claim_links() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 30);
    deposit(escrow, token, array![link(1, 1001, 10), link(2, 1002, 20)]);
    assert_eq!(escrow.reserved(token.contract_address), 30);
    assert_eq!(claim_as(escrow, 2, shadow()), 20);
    assert_eq!(escrow.reserved(token.contract_address), 10);
    assert_eq!(token.balance_of(escrow.contract_address), 10);
}

#[test]
#[should_panic(expected: ('DEPOSIT_NOT_RECEIVED', 'ENTRYPOINT_FAILED'))]
fn many_links_need_the_full_total() {
    let (escrow, token) = setup();
    token.mint(escrow.contract_address, 29);
    deposit(escrow, token, array![link(1, 1001, 10), link(2, 1002, 20)]);
}
