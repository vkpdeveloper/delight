//! Artboard, page and project operations.

use crate::errors::{Result, invalid_op, locked};
use crate::prototype::check_flow;
use crate::read::{DocumentRead, sorted_children};
use crate::staged::{Siblings, Staged, bounds, new_keys};
use crate::validate::{check_coordinate, check_modes, check_name, check_size};
use delight_protocol::{
    Artboard, ArtboardId, CreateArtboard, CreatePage, DeleteArtboard, DeletePage,
    DuplicateArtboard, DuplicatePage, EntityKind, MoveArtboard, MovePage, Node, NodeId, Page,
    PageId, Position, RenamePage, RenameProject, UpdateArtboard, remap_interactions, remap_screens,
};
use std::collections::{BTreeMap, VecDeque};

/// Gap left between an artboard and its duplicate.
const DUPLICATE_GAP: f64 = 80.0;

fn sorted_pages(view: &dyn DocumentRead) -> Vec<Page> {
    let mut pages = view.pages();
    pages.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    pages
}

fn sorted_artboards(view: &dyn DocumentRead, page_id: &PageId) -> Vec<Artboard> {
    let mut artboards = view.artboards_on_page(page_id);
    artboards.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    artboards
}

fn page_siblings(pages: &[Page], except: Option<&PageId>) -> Siblings {
    pages
        .iter()
        .filter(|page| Some(&page.id) != except)
        .map(|page| (page.id.to_string(), page.order.clone()))
        .collect()
}

fn artboard_siblings(artboards: &[Artboard], except: Option<&ArtboardId>) -> Siblings {
    artboards
        .iter()
        .filter(|artboard| Some(&artboard.id) != except)
        .map(|artboard| (artboard.id.to_string(), artboard.order.clone()))
        .collect()
}

impl Staged<'_> {
    fn check_new_page_id(&self, id: &PageId, path: &str) -> Result<()> {
        if !id.is_valid() {
            return Err(invalid_op(path, format!("`{id}` is not a page ID.")));
        }
        if self.page(id).is_some() {
            return Err(invalid_op(
                path,
                format!("The page ID {id} is already used."),
            ));
        }
        Ok(())
    }

    fn check_new_artboard_id(&self, id: &ArtboardId, path: &str) -> Result<()> {
        if !id.is_valid() {
            return Err(invalid_op(path, format!("`{id}` is not an artboard ID.")));
        }
        if self.artboard(id).is_some() {
            return Err(invalid_op(
                path,
                format!("The artboard ID {id} is already used."),
            ));
        }
        Ok(())
    }

    /// Copies an artboard's nodes onto another artboard with new IDs,
    /// keeping their structure, order, bindings, component links and
    /// interactions. Interactions that work on a copied layer point at its
    /// copy, and those that show a screen in `screens` (original to copy)
    /// show the copy.
    fn copy_nodes(
        &mut self,
        from: &ArtboardId,
        to: &ArtboardId,
        screens: &BTreeMap<ArtboardId, ArtboardId>,
    ) {
        // Breadth first, so parents come before children.
        let mut queue: VecDeque<Option<NodeId>> = VecDeque::from([None]);
        let mut originals: Vec<Node> = Vec::new();
        while let Some(parent) = queue.pop_front() {
            for child in sorted_children(self, from, parent.as_ref()) {
                queue.push_back(Some(child.id.clone()));
                originals.push(child);
            }
        }
        let new_ids: BTreeMap<NodeId, NodeId> = originals
            .iter()
            .map(|node| (node.id.clone(), NodeId::generate()))
            .collect();
        for node in originals {
            let mut copy = node.clone();
            copy.id = new_ids[&node.id].clone();
            copy.artboard_id = to.clone();
            copy.parent_id = node.parent_id.as_ref().map(|parent| {
                new_ids
                    .get(parent)
                    .cloned()
                    .unwrap_or_else(|| parent.clone())
            });
            remap_interactions(&mut copy.interactions, &new_ids);
            remap_screens(&mut copy.interactions, screens);
            self.record_created(EntityKind::Node, copy.id.to_string());
            self.set_node_unchecked(copy);
        }
    }

    pub(crate) fn create_artboard(&mut self, op: &CreateArtboard) -> Result<()> {
        let id = op.id.clone().unwrap_or_else(ArtboardId::generate);
        self.check_new_artboard_id(&id, "id")?;
        self.page_or_err(&op.page_id, "pageId")?;
        check_name(&op.name, "name", "artboard")?;
        check_coordinate(op.x, "x")?;
        check_coordinate(op.y, "y")?;
        check_size(op.width, "width", "width")?;
        check_size(op.height, "height", "height")?;
        check_modes(self, &op.modes, "modes")?;
        let artboards = sorted_artboards(self, &op.page_id);
        let order = new_keys(artboards.last().map(|a| a.order.as_str()), None, 1)?.remove(0);
        self.record_created(EntityKind::Artboard, id.to_string());
        self.set_artboard(Artboard {
            id,
            page_id: op.page_id.clone(),
            name: op.name.clone(),
            order,
            x: op.x,
            y: op.y,
            width: op.width,
            height: op.height,
            revision: 0,
            modes: op.modes.clone(),
            locked: false,
            last_edited_by: None,
            flow: None,
        });
        Ok(())
    }

    pub(crate) fn update_artboard(&mut self, op: &UpdateArtboard) -> Result<()> {
        let mut artboard = self.artboard_or_err(&op.artboard_id, "artboardId")?;
        let only_lock = op.name.is_none()
            && op.x.is_none()
            && op.y.is_none()
            && op.width.is_none()
            && op.height.is_none()
            && op.modes.is_none()
            && op.flow.is_none()
            && !op.remove_flow;
        if artboard.locked && !only_lock {
            return Err(locked(
                "artboardId",
                format!("The artboard {} is locked.", artboard.name),
            ));
        }
        if let Some(name) = &op.name {
            check_name(name, "name", "artboard")?;
            artboard.name = name.clone();
        }
        if let Some(x) = op.x {
            check_coordinate(x, "x")?;
            artboard.x = x;
        }
        if let Some(y) = op.y {
            check_coordinate(y, "y")?;
            artboard.y = y;
        }
        if let Some(width) = op.width {
            check_size(width, "width", "width")?;
            artboard.width = width;
        }
        if let Some(height) = op.height {
            check_size(height, "height", "height")?;
            artboard.height = height;
        }
        if let Some(modes) = &op.modes {
            check_modes(self, modes, "modes")?;
            artboard.modes = modes.clone();
        }
        if op.flow.is_some() && op.remove_flow {
            return Err(invalid_op(
                "removeFlow",
                "Send `flow` to start or rename a flow, or `removeFlow` to end it, not both.",
            ));
        }
        if let Some(flow) = &op.flow {
            check_flow(flow, "flow")?;
            artboard.flow = Some(flow.clone());
        }
        if op.remove_flow {
            artboard.flow = None;
        }
        if let Some(is_locked) = op.locked {
            artboard.locked = is_locked;
        }
        if Some(&artboard) != self.artboard(&op.artboard_id).as_ref() {
            self.require_artboard(&artboard.id)?;
            self.set_artboard(artboard);
        }
        Ok(())
    }

    pub(crate) fn move_artboard(&mut self, op: &MoveArtboard) -> Result<()> {
        let mut artboard = self.artboard_or_err(&op.artboard_id, "artboardId")?;
        self.page_or_err(&op.page_id, "pageId")?;
        let siblings = sorted_artboards(self, &op.page_id);
        let (before, after) = bounds(
            &artboard_siblings(&siblings, Some(&artboard.id)),
            &op.position,
            "position",
        )?;
        artboard.order = new_keys(before.as_deref(), after.as_deref(), 1)?.remove(0);
        artboard.page_id = op.page_id.clone();
        self.set_artboard(artboard);
        Ok(())
    }

    pub(crate) fn duplicate_artboard(&mut self, op: &DuplicateArtboard) -> Result<()> {
        let original = self.artboard_or_err(&op.artboard_id, "artboardId")?;
        let id = op.id.clone().unwrap_or_else(ArtboardId::generate);
        self.check_new_artboard_id(&id, "id")?;
        let page_id = op
            .page_id
            .clone()
            .unwrap_or_else(|| original.page_id.clone());
        self.page_or_err(&page_id, "pageId")?;
        let name = op
            .name
            .clone()
            .unwrap_or_else(|| format!("{} copy", original.name));
        check_name(&name, "name", "artboard")?;
        let x = op.x.unwrap_or(original.x + original.width + DUPLICATE_GAP);
        let y = op.y.unwrap_or(original.y);
        check_coordinate(x, "x")?;
        check_coordinate(y, "y")?;
        let siblings = sorted_artboards(self, &page_id);
        let position = if page_id == original.page_id {
            Position::After(delight_protocol::SiblingPosition {
                sibling_id: original.id.to_string(),
            })
        } else {
            Position::End
        };
        let (before, after) = bounds(&artboard_siblings(&siblings, None), &position, "")?;
        let order = new_keys(before.as_deref(), after.as_deref(), 1)?.remove(0);
        self.record_created(EntityKind::Artboard, id.to_string());
        self.set_artboard(Artboard {
            id: id.clone(),
            page_id,
            name,
            order,
            x,
            y,
            width: original.width,
            height: original.height,
            revision: 0,
            modes: original.modes.clone(),
            locked: false,
            last_edited_by: None,
            // A copy of a screen is not the start of the same flow again.
            flow: None,
        });
        // A link from the screen to itself goes to the copy, as it would
        // in a duplicated page.
        let screens = BTreeMap::from([(original.id.clone(), id.clone())]);
        self.copy_nodes(&original.id, &id, &screens);
        Ok(())
    }

    pub(crate) fn delete_artboard(&mut self, op: &DeleteArtboard) -> Result<()> {
        let artboard = self.artboard_or_err(&op.artboard_id, "artboardId")?;
        if artboard.locked {
            return Err(locked(
                "artboardId",
                format!("The artboard {} is locked.", artboard.name),
            ));
        }
        self.remove_artboard(&artboard);
        Ok(())
    }

    pub(crate) fn create_page(&mut self, op: &CreatePage) -> Result<()> {
        let id = op.id.clone().unwrap_or_else(PageId::generate);
        self.check_new_page_id(&id, "id")?;
        check_name(&op.name, "name", "page")?;
        let pages = sorted_pages(self);
        let (before, after) = bounds(&page_siblings(&pages, None), &op.position, "position")?;
        let order = new_keys(before.as_deref(), after.as_deref(), 1)?.remove(0);
        self.record_created(EntityKind::Page, id.to_string());
        self.set_page(Page {
            id,
            name: op.name.clone(),
            order,
        });
        Ok(())
    }

    pub(crate) fn rename_page(&mut self, op: &RenamePage) -> Result<()> {
        let mut page = self.page_or_err(&op.page_id, "pageId")?;
        check_name(&op.name, "name", "page")?;
        if page.name != op.name {
            page.name = op.name.clone();
            self.set_page(page);
        }
        Ok(())
    }

    pub(crate) fn move_page(&mut self, op: &MovePage) -> Result<()> {
        let mut page = self.page_or_err(&op.page_id, "pageId")?;
        let pages = sorted_pages(self);
        let (before, after) = bounds(
            &page_siblings(&pages, Some(&page.id)),
            &op.position,
            "position",
        )?;
        page.order = new_keys(before.as_deref(), after.as_deref(), 1)?.remove(0);
        self.set_page(page);
        Ok(())
    }

    pub(crate) fn duplicate_page(&mut self, op: &DuplicatePage) -> Result<()> {
        let original = self.page_or_err(&op.page_id, "pageId")?;
        let id = op.id.clone().unwrap_or_else(PageId::generate);
        self.check_new_page_id(&id, "id")?;
        let name = op
            .name
            .clone()
            .unwrap_or_else(|| format!("{} copy", original.name));
        check_name(&name, "name", "page")?;
        let pages = sorted_pages(self);
        let (before, after) = bounds(
            &page_siblings(&pages, None),
            &Position::After(delight_protocol::SiblingPosition {
                sibling_id: original.id.to_string(),
            }),
            "",
        )?;
        let order = new_keys(before.as_deref(), after.as_deref(), 1)?.remove(0);
        self.record_created(EntityKind::Page, id.to_string());
        self.set_page(Page {
            id: id.clone(),
            name,
            order,
        });
        // The copy's screens link to each other, not back to the originals.
        let artboards = sorted_artboards(self, &original.id);
        let screens: BTreeMap<ArtboardId, ArtboardId> = artboards
            .iter()
            .map(|artboard| (artboard.id.clone(), ArtboardId::generate()))
            .collect();
        for artboard in artboards {
            let copy_id = screens[&artboard.id].clone();
            self.record_created(EntityKind::Artboard, copy_id.to_string());
            self.set_artboard(Artboard {
                id: copy_id.clone(),
                page_id: id.clone(),
                revision: 0,
                locked: false,
                last_edited_by: None,
                ..artboard.clone()
            });
            self.copy_nodes(&artboard.id, &copy_id, &screens);
        }
        Ok(())
    }

    pub(crate) fn delete_page(&mut self, op: &DeletePage) -> Result<()> {
        let page = self.page_or_err(&op.page_id, "pageId")?;
        if self.pages().len() <= 1 {
            return Err(invalid_op(
                "pageId",
                "A project keeps at least one page, so its last page cannot be deleted.",
            ));
        }
        let artboards = sorted_artboards(self, &page.id);
        if let Some(artboard) = artboards.iter().find(|artboard| artboard.locked) {
            return Err(locked(
                "pageId",
                format!("{} holds the locked artboard {}.", page.name, artboard.name),
            ));
        }
        for artboard in &artboards {
            self.remove_artboard(artboard);
        }
        self.remove_page(&page.id);
        Ok(())
    }

    pub(crate) fn rename_project(&mut self, op: &RenameProject) -> Result<()> {
        check_name(&op.name, "name", "project")?;
        self.project.name = op.name.clone();
        Ok(())
    }
}
