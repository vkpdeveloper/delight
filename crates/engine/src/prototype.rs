//! Prototype rules: what a layer's interactions and an artboard's flow may
//! say.
//!
//! Only interactions that are new or changed in a write are checked against
//! the project. An interaction that was already stored is left alone, so a
//! screen deleted later never blocks work on the layer that linked to it;
//! lint reports such a link as `prototype-broken-link` instead.

use crate::errors::{Result, at, invalid_op, join, not_found};
use crate::read::DocumentRead;
use crate::tsx::TsxInteraction;
use crate::validate::scalar_fits;
use delight_protocol::{
    Action, ArtboardId, ComponentPropType, ErrorCode, Flow, Interaction, MAX_DELAY_MS,
    MAX_DURATION_MS, MAX_FLOW_DESCRIPTION_CHARS, MAX_FLOW_NAME_CHARS, MAX_INTENT_CHARS,
    MAX_INTERACTIONS, Node, NodeKind, ProtocolError, ScalarValue, Transition, Trigger,
    is_allowed_url, is_valid_shortcut,
};

/// The list with every transition normalized, as it is stored.
pub(crate) fn normalized(interactions: &[Interaction]) -> Vec<Interaction> {
    interactions.iter().map(Interaction::normalized).collect()
}

/// Checks the interactions `node` will have. Interactions equal to one in
/// `before` (what the layer had) are not checked against the project.
pub(crate) fn check_interactions(
    view: &dyn DocumentRead,
    node: &Node,
    before: &[Interaction],
    path: &str,
) -> Result<()> {
    let list = &node.interactions;
    if list.len() > MAX_INTERACTIONS {
        return Err(invalid_op(
            path,
            format!(
                "{} has {} interactions; a layer may have at most {MAX_INTERACTIONS}.",
                node.name,
                list.len()
            ),
        ));
    }
    for (index, interaction) in list.iter().enumerate() {
        let item_path = format!("{path}[{index}]");
        if list[..index].contains(interaction) {
            return Err(invalid_op(
                item_path,
                "This interaction is given twice. Keep one of them.",
            ));
        }
        if before.contains(interaction) {
            continue;
        }
        check_interaction(view, node, interaction, &item_path)?;
    }
    Ok(())
}

fn check_interaction(
    view: &dyn DocumentRead,
    node: &Node,
    interaction: &Interaction,
    path: &str,
) -> Result<()> {
    let trigger_path = join(path, "trigger");
    match &interaction.trigger {
        Trigger::KeyDown(key) => {
            if !is_valid_shortcut(&key.shortcut) {
                return Err(invalid_op(
                    join(&trigger_path, "shortcut"),
                    format!(
                        "`{}` is not a key or shortcut. Write a key name such as `Escape`, \
                         `ArrowDown` or `k`, after optional modifiers joined by `+`: `Mod+K`.",
                        key.shortcut
                    ),
                ));
            }
        }
        Trigger::AfterDelay(delay) => {
            if delay.delay_ms > MAX_DELAY_MS {
                return Err(invalid_op(
                    join(&trigger_path, "delayMs"),
                    format!("A delay may be at most {MAX_DELAY_MS} ms."),
                ));
            }
        }
        _ => {}
    }
    if let Some(intent) = &interaction.intent {
        let intent_path = join(path, "intent");
        if intent.trim().is_empty() {
            return Err(invalid_op(
                intent_path,
                "`intent` cannot be blank; say what the interaction means, or leave it out.",
            ));
        }
        if intent.chars().count() > MAX_INTENT_CHARS {
            return Err(invalid_op(
                intent_path,
                format!("`intent` is longer than {MAX_INTENT_CHARS} characters."),
            ));
        }
    }

    let action_path = join(path, "action");
    if let Some(transition) = interaction.action.transition() {
        check_transition(transition, &join(&action_path, "transition"))?;
    }
    if let Some(artboard_id) = interaction.action.artboard()
        && view.artboard(artboard_id).is_none()
    {
        return Err(not_found(
            join(&action_path, "artboardId"),
            format!("No artboard {artboard_id} exists to show."),
        )
        .with_next_action("Use an artboard ID from `context` or `canvas`, or create it first."));
    }
    match &interaction.action {
        Action::ScrollTo(target)
        | Action::Show(target)
        | Action::Hide(target)
        | Action::ToggleVisibility(target) => {
            if target.node_id != node.id && view.node(&target.node_id).is_none() {
                return Err(not_found(
                    join(&action_path, "nodeId"),
                    format!("No layer {} exists.", target.node_id),
                ));
            }
        }
        Action::OpenUrl(action) => {
            if !is_allowed_url(&action.url) {
                return Err(invalid_op(
                    join(&action_path, "url"),
                    format!(
                        "`{}` is not an address a prototype may open. Use a full `https://`, \
                         `http://`, `mailto:` or `tel:` address.",
                        action.url
                    ),
                ));
            }
        }
        Action::Set(action) => {
            let target = target_instance(view, node, action.node_id.as_ref(), &action_path)?;
            check_set(view, &target, &action.name, &action.value, &action_path)?;
        }
        Action::Toggle(action) => {
            let target = target_instance(view, node, action.node_id.as_ref(), &action_path)?;
            check_toggle(view, &target, &action.name, &action_path)?;
        }
        _ => {}
    }
    Ok(())
}

fn check_transition(transition: &Transition, path: &str) -> Result<()> {
    if transition.duration_ms > MAX_DURATION_MS {
        return Err(invalid_op(
            join(path, "durationMs"),
            format!("A transition may last at most {MAX_DURATION_MS} ms."),
        ));
    }
    Ok(())
}

/// The instance a `set` or `toggle` changes: the one it names, or the
/// interaction's own layer.
fn target_instance(
    view: &dyn DocumentRead,
    node: &Node,
    target: Option<&delight_protocol::NodeId>,
    path: &str,
) -> Result<Node> {
    let (target, target_path) = match target {
        None => (node.clone(), path.to_owned()),
        Some(id) if *id == node.id => (node.clone(), join(path, "nodeId")),
        Some(id) => {
            let target_path = join(path, "nodeId");
            let found = view
                .node(id)
                .ok_or_else(|| not_found(&target_path, format!("No layer {id} exists.")))?;
            (found, target_path)
        }
    };
    if target.kind != NodeKind::Instance || target.instance.is_none() {
        return Err(invalid_op(
            target_path,
            format!(
                "{} is not a component instance, so it has no variants or properties to \
                 change. Use `show`, `hide` or `toggleVisibility` for plain layers.",
                target.name
            ),
        ));
    }
    Ok(target)
}

fn definition_of(
    view: &dyn DocumentRead,
    target: &Node,
    path: &str,
) -> Result<delight_protocol::ComponentDefinition> {
    let instance = target
        .instance
        .as_ref()
        .ok_or_else(|| invalid_op(path, format!("{} is not an instance.", target.name)))?;
    view.component(&instance.component_id).ok_or_else(|| {
        not_found(
            path,
            format!(
                "The component {} that {} links to is not in the library.",
                instance.component_id, target.name
            ),
        )
    })
}

fn check_set(
    view: &dyn DocumentRead,
    target: &Node,
    name: &str,
    value: &ScalarValue,
    path: &str,
) -> Result<()> {
    let definition = definition_of(view, target, path)?;
    let name_path = join(path, "name");
    let value_path = join(path, "value");
    if let Some(axis) = definition.variants.iter().find(|axis| axis.name == name) {
        let options: Vec<&str> = axis.options.iter().map(|o| o.name.as_str()).collect();
        return match value {
            ScalarValue::String(option) if options.contains(&option.as_str()) => Ok(()),
            _ => Err(at(
                ErrorCode::TypeMismatch,
                value_path,
                format!(
                    "{} has no {name} `{}`. Use one of: {}.",
                    definition.name,
                    scalar_text(value),
                    options.join(", ")
                ),
            )),
        };
    }
    if let Some(property) = definition.properties.iter().find(|p| p.name == name) {
        if scalar_fits(property, value) {
            return Ok(());
        }
        return Err(at(
            ErrorCode::TypeMismatch,
            value_path,
            format!(
                "`{name}` on {} cannot be `{}`.",
                definition.name,
                scalar_text(value)
            ),
        ));
    }
    Err(unknown_name(&definition, name, &name_path))
}

fn check_toggle(view: &dyn DocumentRead, target: &Node, name: &str, path: &str) -> Result<()> {
    let definition = definition_of(view, target, path)?;
    let name_path = join(path, "name");
    if let Some(axis) = definition.variants.iter().find(|axis| axis.name == name) {
        if axis.options.len() == 2 {
            return Ok(());
        }
        return Err(invalid_op(
            name_path,
            format!(
                "{name} on {} has {} options, so it cannot be toggled. Use `set` with the option \
                 to show.",
                definition.name,
                axis.options.len()
            ),
        ));
    }
    if let Some(property) = definition.properties.iter().find(|p| p.name == name) {
        let two_options =
            property.prop_type == ComponentPropType::Enum && property.options.len() == 2;
        if property.prop_type == ComponentPropType::Boolean || two_options {
            return Ok(());
        }
        return Err(invalid_op(
            name_path,
            format!(
                "`{name}` on {} is not a boolean, so it cannot be toggled. Use `set` with a \
                 value.",
                definition.name
            ),
        ));
    }
    Err(unknown_name(&definition, name, &name_path))
}

fn unknown_name(
    definition: &delight_protocol::ComponentDefinition,
    name: &str,
    path: &str,
) -> ProtocolError {
    let mut names: Vec<&str> = definition
        .variants
        .iter()
        .map(|a| a.name.as_str())
        .collect();
    names.extend(definition.properties.iter().map(|p| p.name.as_str()));
    let known = if names.is_empty() {
        format!("{} has no variants or properties.", definition.name)
    } else {
        format!("Use one of: {}.", names.join(", "))
    };
    at(
        ErrorCode::UnknownProperty,
        path,
        format!(
            "{} has no variant axis or property `{name}`. {known}",
            definition.name
        ),
    )
}

fn scalar_text(value: &ScalarValue) -> String {
    match value {
        ScalarValue::Bool(value) => value.to_string(),
        ScalarValue::Number(value) => value.to_string(),
        ScalarValue::String(value) => value.clone(),
    }
}

/// Checks a flow's name and description.
pub(crate) fn check_flow(flow: &Flow, path: &str) -> Result<()> {
    if flow.name.trim().is_empty() {
        return Err(invalid_op(join(path, "name"), "A flow needs a name."));
    }
    if flow.name.chars().count() > MAX_FLOW_NAME_CHARS {
        return Err(invalid_op(
            join(path, "name"),
            format!("A flow name may be at most {MAX_FLOW_NAME_CHARS} characters."),
        ));
    }
    if flow.description.chars().count() > MAX_FLOW_DESCRIPTION_CHARS {
        return Err(invalid_op(
            join(path, "description"),
            format!("A flow description may be at most {MAX_FLOW_DESCRIPTION_CHARS} characters."),
        ));
    }
    Ok(())
}

/// Interactions from markup, with screens written by name resolved to
/// artboard IDs. A name matches an artboard's name exactly: one on the page
/// of `artboard_id` first, then one anywhere in the project.
pub(crate) fn resolve_tsx(
    view: &dyn DocumentRead,
    interactions: Vec<TsxInteraction>,
    artboard_id: &ArtboardId,
) -> Result<Vec<Interaction>> {
    let mut out = Vec::with_capacity(interactions.len());
    for item in interactions {
        let mut interaction = item.interaction;
        if let Some(name) = &item.screen_name {
            let id = resolve_screen(view, name, artboard_id).map_err(|mut error| {
                if item.line > 0 {
                    error.details.line = Some(item.line);
                    error.details.column = Some(item.column);
                }
                error
            })?;
            if let Some(slot) = interaction.action.artboard_mut() {
                *slot = id;
            }
        }
        out.push(interaction.normalized());
    }
    Ok(out)
}

fn resolve_screen(
    view: &dyn DocumentRead,
    name: &str,
    artboard_id: &ArtboardId,
) -> Result<ArtboardId> {
    let page = view.artboard(artboard_id).map(|artboard| artboard.page_id);
    let mut same_page = Vec::new();
    let mut elsewhere = Vec::new();
    for page_record in view.pages() {
        for artboard in view.artboards_on_page(&page_record.id) {
            if artboard.name == name {
                if Some(&artboard.page_id) == page.as_ref() {
                    same_page.push(artboard);
                } else {
                    elsewhere.push(artboard);
                }
            }
        }
    }
    let describe = |list: &[delight_protocol::Artboard]| {
        list.iter()
            .map(|artboard| format!("{} ({})", artboard.id, artboard.name))
            .collect::<Vec<_>>()
            .join(", ")
    };
    match (same_page.as_slice(), elsewhere.as_slice()) {
        ([only], _) => Ok(only.id.clone()),
        ([], [only]) => Ok(only.id.clone()),
        ([], []) => Err(at(
            ErrorCode::InvalidTsx,
            "tsx",
            format!("No artboard is named “{name}”."),
        )
        .with_next_action(
            "Write the artboard's ID (`ab_…`) from `context` or `canvas`, or its exact name.",
        )),
        (several, _) if several.len() > 1 => Err(at(
            ErrorCode::InvalidTsx,
            "tsx",
            format!(
                "More than one artboard on this page is named “{name}”: {}.",
                describe(several)
            ),
        )
        .with_next_action("Write the ID of the one you mean.")),
        (_, several) => Err(at(
            ErrorCode::InvalidTsx,
            "tsx",
            format!(
                "More than one artboard is named “{name}”: {}.",
                describe(several)
            ),
        )
        .with_next_action("Write the ID of the one you mean.")),
    }
}
