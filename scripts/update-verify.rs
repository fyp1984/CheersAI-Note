//! Independent smoke check for the signed macOS update archive, including version binding.
use minisign_verify::{PublicKey, Signature};
use std::{env, fs};
fn main() {
    let args: Vec<_> = env::args().skip(1).collect();
    assert_eq!(
        args.len(),
        4,
        "expected decoded public key, decoded signature, version, package"
    );
    let key =
        PublicKey::decode(&fs::read_to_string(&args[0]).unwrap()).expect("malformed public key");
    let signature =
        Signature::decode(&fs::read_to_string(&args[1]).unwrap()).expect("malformed signature");
    let mut bytes = fs::read(&args[3]).expect("missing package");
    key.verify(&bytes, &signature, true)
        .expect("updater signature mismatch");
    let tag = format!("version:{}", args[2]);
    assert!(
        signature.trusted_comment().split('\t').any(|s| s == tag),
        "signed version mismatch"
    );
    bytes[0] ^= 1;
    assert!(
        key.verify(&bytes, &signature, true).is_err(),
        "tamper test failed"
    );
    println!("Verified signature, signed version and tamper rejection.");
}
