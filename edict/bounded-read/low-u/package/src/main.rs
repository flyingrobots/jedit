//! The consistent low-bound package of the W9 low-U mutation run.
//!
//! `jedit-w9-low-u-package IN OUT` reads the package Jim compiled from its own
//! source, asks Echo's one bound calculation (`echo-edict-semantic-bound`,
//! which the run has built from a scratch copy of Echo with the guard's price
//! removed) for the bound of the package's own intent, sets both carried bound
//! fields to it, recomputes the Core, target IR and closure identities, and
//! writes the result. It is the package a compiler and lowerer that computed
//! that bound would have produced; no byte is edited by hand. It prints
//! `W9_LOW_U_CALCULATED_BOUND <units>` for the run to assert.

use anyhow::{anyhow, bail, Context, Result};
use echo_edict_canonical::{
    decode_canonical_cbor_v1, digest_canonical_value_bytes_v1, encode_canonical_cbor_v1,
    CanonicalValueV1 as Cbor,
};
use echo_edict_semantic_bound::{bounded_read_semantic_bound, AMBYTE_TARIFF_2};

const CORE_DOMAIN: &str = "edict.core.module/v1";
const TARGET_IR_DOMAIN: &str = "edict.target-ir.artifact/v1";
const CALCULATED_MARKER: &str = "W9_LOW_U_CALCULATED_BOUND";

fn text(value: &str) -> Cbor {
    Cbor::Text(value.to_owned())
}

fn entry_mut<'a>(value: &'a mut Cbor, key: &str) -> Result<&'a mut Cbor> {
    let Cbor::Map(entries) = value else {
        bail!("expected a map holding {key}");
    };
    entries
        .iter_mut()
        .find_map(|(name, found)| (*name == text(key)).then_some(found))
        .ok_or_else(|| anyhow!("no field {key}"))
}

fn embedded(parent: &mut Cbor, key: &str) -> Result<Cbor> {
    let Cbor::Bytes(bytes) = entry_mut(parent, key)?.clone() else {
        bail!("{key} is not bytes");
    };
    decode_canonical_cbor_v1(&bytes).map_err(|error| anyhow!("{key}: {error:?}"))
}

fn encode(value: &Cbor) -> Result<Vec<u8>> {
    encode_canonical_cbor_v1(value).map_err(|error| anyhow!("encode: {error:?}"))
}

fn bound_record(units: u64) -> Cbor {
    Cbor::Map(vec![
        (text("tariff"), text(AMBYTE_TARIFF_2)),
        (text("units"), Cbor::Integer(units.into())),
    ])
}

/// The bound Echo's calculation gives for the package's own intent, and the
/// package with both carried bound fields and every dependent identity set
/// from it.
fn rewrite(package: &[u8]) -> Result<(u64, Vec<u8>)> {
    let mut root = decode_canonical_cbor_v1(package).map_err(|error| anyhow!("package: {error:?}"))?;
    let mut program = embedded(&mut root, "program")?;
    let core = embedded(&mut program, "core_artifact")?;
    let mut target = embedded(&mut program, "target_ir_artifact")?;
    let configuration = embedded(&mut program, "target_configuration_artifact")?;
    let Cbor::Text(intent_name) = entry_mut(&mut program, "intent")?.clone() else {
        bail!("the program names its intent");
    };
    let Cbor::Map(intents) = entry_mut(&mut target, "intents")? else {
        bail!("intents is not a map");
    };
    let mut calculated = None;
    for (name, intent) in intents.iter_mut() {
        if *name == Cbor::Text(intent_name.clone()) {
            let bound = bounded_read_semantic_bound(AMBYTE_TARIFF_2, intent, &configuration, &core)
                .map_err(|refusal| anyhow!("the calculation refused: {refusal:?}"))?;
            calculated = Some(bound.units);
        }
    }
    let units = calculated.context("the program's intent is not in its target IR")?;
    let Cbor::Map(intents) = entry_mut(&mut target, "intents")? else {
        bail!("intents is not a map");
    };
    for (_, intent) in intents.iter_mut() {
        *entry_mut(intent, "semanticBound")? = bound_record(units);
    }
    let core_identity = digest_canonical_value_bytes_v1(CORE_DOMAIN, &core)
        .map_err(|error| anyhow!("core identity: {error:?}"))?;
    let target_identity = digest_canonical_value_bytes_v1(TARGET_IR_DOMAIN, &target)
        .map_err(|error| anyhow!("target identity: {error:?}"))?;
    *entry_mut(&mut program, "target_ir_artifact")? = Cbor::Bytes(encode(&target)?);
    *entry_mut(&mut root, "program")? = Cbor::Bytes(encode(&program)?);
    let closure = entry_mut(&mut root, "semantic_closure")?;
    *entry_mut(closure, "target_ir_identity")? = Cbor::Bytes(target_identity.to_vec());
    *entry_mut(closure, "core_identity")? = Cbor::Bytes(core_identity.to_vec());
    *entry_mut(&mut root, "semantic_bound")? = bound_record(units);
    Ok((units, encode(&root)?))
}

fn main() -> Result<()> {
    let mut arguments = std::env::args().skip(1);
    let (Some(input), Some(output), None) = (arguments.next(), arguments.next(), arguments.next())
    else {
        bail!("usage: jedit-w9-low-u-package IN OUT");
    };
    let package = std::fs::read(&input).with_context(|| format!("reading {input}"))?;
    let (units, rewritten) = rewrite(&package)?;
    std::fs::write(&output, rewritten).with_context(|| format!("writing {output}"))?;
    println!("{CALCULATED_MARKER} {units}");
    Ok(())
}
