#!/usr/bin/env node
/**
 * Fremion Studio — Zero-Dependency Pure-Node MCP Server (`W10-M1`, `ADR-043`)
 *
 * Implements Model Context Protocol (MCP 2024-11-05) over stdio JSON-RPC 2.0
 * (newline-delimited JSON, with Content-Length fallback on input).
 * Writes ONLY protocol JSON messages to stdout; diagnostics go strictly to stderr.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { discoverStudioSession } from '../src/studio/session-discovery.js';
import {
  FOOT_LOCK_DIAGNOSTICS_SYMBOL,
  retargetPoseStreamToMotion,
} from '../src/primitives/motion-retargeter.js';
import { exportMatchMoveToCameraSidecar } from '../src/primitives/planar-tracker.js';
import { mergeCompositorPatch } from '../src/studio/w12/sidecars/compositor-sidecar.js';
import { mergeGraphPatch } from '../src/studio/w12/sidecars/graph-sidecar.js';
import { validateStateMachine } from '../src/studio/w12/sidecars/motion-sidecar.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = Object.freeze({
  name: 'fremion-studio-mcp',
  version: '1.13.0',
});

export const MCP_RESOURCES = Object.freeze([
  {
    uri: 'fremion://scene',
    name: 'Active Fremion Scene',
    description: 'Active scene metadata, timeline beats/chapters/markers, stage nodes, and sidecars.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://collab/state',
    name: 'Collaboration State',
    description: 'Full Human + AI collaboration state (history, annotations, proposals, messages, presence).',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://collab/annotations',
    name: 'Review Annotations',
    description: 'Frame/world-pinned review annotations and replies.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://collab/proposals',
    name: 'AI Proposals Queue',
    description: 'Pending and decided layout/timings/annotation proposals.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://assets',
    name: 'Workspace Assets & Templates',
    description: 'Offline fonts, Foley presets, character poses/actions, maps, archival media, and templates.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://board',
    name: 'Storyboard Board',
    description: 'Active scene Excalidraw v2 storyboard board (board.excalidraw), frames, draft count, and undo/redo state.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://projects',
    name: 'Workspace Projects',
    description: 'Managed Fremion projects under projects/, legacy scenes/* discovery entries, and template metadata.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://character-motion',
    name: 'Character Motion Sidecar',
    description: 'Active scene fremion.motion/v2 sidecar, discovered StickCharacterRig rigs, constraints, layers, clips, poses, and Wave 13 seams.',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://compositor',
    name: 'Compositor Sidecar',
    description: 'Active scene fremion.compositor/v1 sidecar (layers, rotoscope masks, planar tracks, colorGrade, halation, grain).',
    mimeType: 'application/json',
  },
  {
    uri: 'fremion://graph',
    name: 'Procedural Graph Sidecar',
    description: 'Active scene fremion.graph/v1 sidecar (DAG nodes, typed edges, seed, fps, stage mount configuration).',
    mimeType: 'application/json',
  },
]);

export const MCP_TOOLS = Object.freeze([
  {
    name: 'studio_status',
    description: 'Get live Studio server health, active scene path/id, platform info, and session registration state.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_get_scene',
    description: 'Fetch active scene structure, timeline beats/chapters/markers, serialized nodes, and spatial world.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_seek_frame',
    description: 'Broadcast a live playhead seek event to move the human Studio preview to a target integer frame.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'integer', minimum: 0, description: 'Target integer frame index.' },
        note: { type: 'string', description: 'Optional editorial note explaining why the playhead moved.' },
        authorName: { type: 'string', description: 'Optional agent display name.' },
      },
      required: ['frame'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_capture_frame',
    description: 'Render and capture a live PNG snapshot of integer frame N so the AI agent can inspect it directly.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'integer', minimum: 0, default: 0, description: 'Integer frame index to capture.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_get_collab_state',
    description: 'Get full Human + AI collaboration state (undo/redo history, annotations, proposals, messages, presence).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_list_annotations',
    description: 'List review annotations/pins with optional filtering by status, category, nodeId, or frame.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'in_progress', 'resolved'] },
        category: { type: 'string', enum: ['layout', 'timing', 'math', 'audio', 'style', 'general'] },
        nodeId: { type: 'string' },
        frame: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_add_annotation',
    description: 'Add a frame/world-pinned review annotation for the human or AI collaborator.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'integer', minimum: 0 },
        text: { type: 'string', minLength: 1, maxLength: 2000 },
        category: { type: 'string', enum: ['layout', 'timing', 'math', 'audio', 'style', 'general'], default: 'general' },
        nodeId: { type: 'string' },
        worldX: { type: 'number' },
        worldY: { type: 'number' },
        timeSec: { type: 'number', minimum: 0 },
        authorName: { type: 'string', default: 'fremion-mcp-agent' },
      },
      required: ['frame', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_update_annotation',
    description: 'Update an existing annotation status, text, category, coordinates, frame, or nodeId.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        status: { type: 'string', enum: ['open', 'in_progress', 'resolved'] },
        text: { type: 'string', minLength: 1, maxLength: 2000 },
        category: { type: 'string', enum: ['layout', 'timing', 'math', 'audio', 'style', 'general'] },
        frame: { type: 'integer', minimum: 0 },
        worldX: { type: 'number' },
        worldY: { type: 'number' },
        nodeId: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_reply_annotation',
    description: 'Reply to a review annotation thread.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        text: { type: 'string', minLength: 1, maxLength: 2000 },
        authorName: { type: 'string', default: 'fremion-mcp-agent' },
      },
      required: ['id', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_list_proposals',
    description: 'List AI patch proposals filtered by optional status or target.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'superseded'] },
        target: { type: 'string', enum: ['layout', 'timings', 'annotation'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_propose_patch',
    description: 'Submit a structured layout, timings, or annotation diff proposal for human review.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        rationale: { type: 'string', maxLength: 2000 },
        target: { type: 'string', enum: ['layout', 'timings', 'annotation'] },
        patch: { type: 'object' },
        previewSummary: { type: 'string', maxLength: 2000 },
        annotationId: { type: 'string' },
        authorName: { type: 'string', default: 'fremion-mcp-agent' },
      },
      required: ['title', 'target', 'patch'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_post_message',
    description: 'Post a chat, action, or system message to the shared Human <-> AI collaboration thread.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 2000 },
        kind: { type: 'string', enum: ['chat', 'action', 'system'], default: 'chat' },
        refs: { type: 'object' },
        authorName: { type: 'string', default: 'fremion-mcp-agent' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_set_presence',
    description: 'Register or update the AI agent live presence, active frame, node focus, and status.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        activeFrame: { type: 'integer', minimum: 0, default: 0 },
        activeNodeId: { type: 'string' },
        status: { type: 'string', enum: ['idle', 'inspecting', 'proposing', 'editing', 'rendering'], default: 'inspecting' },
        capabilities: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'name'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_run_audit',
    description: 'Run Studio QA audit ("geometry" pure-Node fast check or "full" 4-auditor suite).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['geometry', 'full'], default: 'geometry' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_auto_repair_propose',
    description: 'Run geometry audit and generate layout Proposals for any overlap, clipping, or safe-margin defects.',
    inputSchema: {
      type: 'object',
      properties: {
        frames: { type: 'array', items: { type: 'integer', minimum: 0 } },
        autoApply: { type: 'boolean', default: false },
        authorName: { type: 'string', default: 'fremion-auto-repair' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_list_assets',
    description: 'List bundled fonts, Foley presets, character poses/actions, workspace files, and project templates.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_create_scene',
    description: 'Scaffold a runnable Obsidian ESM scene under scenes/ from one of 5 curated templates.',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', enum: ['blank', 'manim_proof', 'calculus_riemann', 'multi_camera', 'mesh_3d'], default: 'blank' },
        name: { type: 'string', minLength: 1 },
        title: { type: 'string' },
        subdir: { type: 'string' },
        relPath: { type: 'string' },
        overwrite: { type: 'boolean', default: false },
        select: { type: 'boolean', default: false },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_export_mp4',
    description: 'Trigger a headless 1080p60 MP4 render job inside Studio (output strictly contained in renders/).',
    inputSchema: {
      type: 'object',
      properties: {
        outPath: { type: 'string' },
        crf: { type: 'integer', minimum: 0, maximum: 51 },
        proxy: { type: 'number', minimum: 0.1, maximum: 1.0 },
        chunks: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_board_get',
    description: 'Get the active scene storyboard board (board.excalidraw), frame list, draft count, and undo/redo state.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_board_draw',
    description: 'Add/update/delete elements or add a 16:9 frame on board.excalidraw. Defaults draft=true for AI agent review.',
    inputSchema: {
      type: 'object',
      properties: {
        elements: { type: 'array', items: { type: 'object' }, description: 'Excalidraw v2 elements to upsert.' },
        deleteIds: { type: 'array', items: { type: 'string' }, description: 'Element IDs to delete from board.' },
        addFrame: {
          description: 'Set true or provide frame options ({ id, name, x, y, width, height, note }) to create a 16:9 frame card.',
          oneOf: [{ type: 'boolean' }, { type: 'object' }],
        },
        draft: { type: 'boolean', default: true, description: 'Mark created/updated elements as AI draft awaiting human approval.' },
        authorName: { type: 'string', default: 'fremion-mcp-agent' },
        note: { type: 'string', maxLength: 2000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_board_capture_png',
    description: 'Render board.excalidraw (all frames or a single frame id/index) to a PNG image via shared pure-Canvas2D renderer.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: {
          description: 'Target frame selector: "all", frame id, or 0-based frame index.',
          oneOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
          default: 'all',
        },
        width: { type: 'integer', minimum: 160, maximum: 3840, default: 1280 },
        height: { type: 'integer', minimum: 90, maximum: 2160, default: 720 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_board_compile',
    description: 'Compile board.excalidraw 1-way into a runnable ESM scene module strictly inside workspace scenes/.',
    inputSchema: {
      type: 'object',
      properties: {
        outPath: { type: 'string', minLength: 1, description: 'Target .js path under scenes/ (e.g. "scenes/my-board/scene.js").' },
        overwrite: { type: 'boolean', default: false },
        includeDrafts: { type: 'boolean', default: true, description: 'Set false to refuse compiling while unapproved AI drafts remain.' },
        id: { type: 'string' },
        fps: { type: 'integer', minimum: 1, maximum: 120 },
        width: { type: 'integer', minimum: 160, maximum: 7680 },
        height: { type: 'integer', minimum: 90, maximum: 4320 },
        durationInFrames: { type: 'integer', minimum: 1 },
      },
      required: ['outPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_project_list',
    description: 'List managed Fremion projects under projects/ alongside compatible legacy scenes under scenes/.',
    inputSchema: {
      type: 'object',
      properties: {
        includeArchived: { type: 'boolean', default: true, description: 'Include archived projects.' },
        includeLegacyScenes: { type: 'boolean', default: true, description: 'Include read-only scenes/* entries.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_project_create',
    description: 'Create a new managed Fremion project from one of the 5 templates; marks lastAuthor="agent" and emits live SSE project-updated.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', minLength: 1, description: 'Project slug (lowercase alphanumeric, hyphen, underscore).' },
        title: { type: 'string', minLength: 1, description: 'Display title (NFC Vietnamese or English).' },
        description: { type: 'string', description: 'Optional project description.' },
        template: {
          type: 'string',
          enum: ['blank', 'manim_proof', 'calculus_riemann', 'multi_camera', 'mesh_3d'],
          default: 'blank',
        },
        aspect: { type: 'string', enum: ['16:9', '9:16', '1:1'], default: '16:9' },
        fps: { type: 'integer', enum: [30, 60], default: 60 },
        locale: { type: 'string', enum: ['vi', 'en'], default: 'vi' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_project_open',
    description: 'Open a managed project in the live Studio server, switching the active scene and broadcasting SSE.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, description: 'Project slug to open.' },
        scenePath: { type: 'string', description: 'Optional relative scene file inside the project.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_project_checkpoint',
    description: 'Create a named checkpoint, diff snapshots, list history, or restore a checkpoint (auto-creates safety backup).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, description: 'Target project slug.' },
        action: {
          type: 'string',
          enum: ['create', 'list', 'diff', 'restore'],
          default: 'create',
        },
        name: { type: 'string', description: 'Checkpoint name when action="create".' },
        note: { type: 'string', description: 'Optional note when action="create".' },
        fromId: { type: 'string', description: 'Source checkpoint ID when action="diff".' },
        toId: { type: 'string', description: 'Target checkpoint ID or "working" when action="diff".' },
        checkpointId: { type: 'string', description: 'Checkpoint ID to restore when action="restore".' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_project_integrity',
    description: 'Audit project manifest, scenes, sidecars, missing assets, and unused files.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, description: 'Target project slug.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_project_package',
    description: 'Run pre-flight audit and build a deterministic portable POSIX USTAR .tar.gz archive for a project.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, description: 'Target project slug.' },
        dryRun: { type: 'boolean', default: false, description: 'Run pre-flight audit without writing archive.' },
        outPath: { type: 'string', description: 'Optional safe relative .tar.gz output path under dist/packages/.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_get_rig',
    description: 'List discovered StickCharacterRig actors or inspect one rig (joints, constraints, layers, clips, and Wave 13 seams).',
    inputSchema: {
      type: 'object',
      properties: {
        rigId: { type: 'string', minLength: 1, description: 'Optional rigId filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_set_pose',
    description: 'Set bone angles, expression, or facing on a character rig, deterministically clamped by anatomical jointConstraints.',
    inputSchema: {
      type: 'object',
      properties: {
        rigId: { type: 'string', minLength: 1, description: 'Target StickCharacterRig ID.' },
        pose: { type: 'object', description: 'Partial or full pose angles in radians.' },
        expression: {
          type: 'string',
          enum: ['neutral', 'curious', 'focused', 'excited', 'shocked', 'proud', 'thinking'],
        },
        facing: { type: 'integer', enum: [-1, 1] },
        fps: { type: 'integer', enum: [12, 24, 30, 45, 60] },
        mirrorLR: { type: 'boolean', default: false, description: 'Mirror left/right limb pose angles deterministically.' },
        space: { type: 'string', enum: ['2d', '2.5d', '3d'] },
        lookAt: { type: 'object' },
        ikTargets: { type: 'object' },
      },
      required: ['rigId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_add_keyframe',
    description: 'Append a motion keyframe on a character layer at an exact integer frame with easing (never wipes existing keyframes).',
    inputSchema: {
      type: 'object',
      properties: {
        rigId: { type: 'string', minLength: 1, description: 'Target StickCharacterRig ID.' },
        layerId: { type: 'string', minLength: 1, description: 'Optional target layer ID (defaults to layer_base).' },
        frame: { type: 'integer', minimum: 0, description: 'Exact integer frame index.' },
        pose: { type: 'object', description: 'Partial or full pose angles in radians.' },
        expression: {
          type: 'string',
          enum: ['neutral', 'curious', 'focused', 'excited', 'shocked', 'proud', 'thinking'],
        },
        facing: { type: 'integer', enum: [-1, 1] },
        easing: { type: 'string', default: 'power3.inOut' },
        lookAt: { type: 'object' },
        ikTargets: { type: 'object' },
      },
      required: ['rigId', 'frame'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_apply_action',
    description: 'Append a reusable action clip instance (walk, wave, point, jump, etc.) with speed, trim, loop, reverse, blend, and weight.',
    inputSchema: {
      type: 'object',
      properties: {
        rigId: { type: 'string', minLength: 1, description: 'Target StickCharacterRig ID.' },
        actionId: { type: 'string', minLength: 1, description: 'Built-in or library action ID.' },
        name: { type: 'string', maxLength: 80 },
        startFrame: { type: 'integer', minimum: 0, default: 0 },
        durationFrames: { type: 'integer', minimum: 1 },
        speed: { type: 'number', minimum: 0.1, maximum: 8, default: 1 },
        trimIn: { type: 'number', minimum: 0, maximum: 0.99, default: 0 },
        trimOut: { type: 'number', minimum: 0.01, maximum: 1, default: 1 },
        loop: { type: 'boolean', default: false },
        reverse: { type: 'boolean', default: false },
        blendInFrames: { type: 'integer', minimum: 0, default: 6 },
        blendOutFrames: { type: 'integer', minimum: 0, default: 6 },
        weight: { type: 'number', minimum: 0, maximum: 1, default: 1 },
        mode: { type: 'string', enum: ['override', 'additive'], default: 'override' },
        boneGroup: { type: 'string', default: 'all' },
      },
      required: ['rigId', 'actionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_save_pose',
    description: 'Save a named pose to the project sidecar pose library or personal workspace pose library.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        id: { type: 'string', minLength: 1, maxLength: 80 },
        category: { type: 'string', maxLength: 48, default: 'Custom' },
        tags: { type: 'array', items: { type: 'string' } },
        pose: { type: 'object', description: 'Pose bone angles in radians.' },
        expression: {
          type: 'string',
          enum: ['neutral', 'curious', 'focused', 'excited', 'shocked', 'proud', 'thinking'],
          default: 'neutral',
        },
        scope: { type: 'string', enum: ['project', 'personal'], default: 'project' },
      },
      required: ['name', 'pose'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_capture_preview',
    description: 'Capture a live PNG preview frame reflecting the active fremion.motion/v2 character motion sidecar.',
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'integer', minimum: 0, default: 0, description: 'Integer frame index to capture.' },
        rigId: { type: 'string', minLength: 1, description: 'Optional rigId metadata tag.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_compositor_get',
    description: 'Get the active scene fremion.compositor/v1 sidecar document (layers, masks, tracks, grading, halation, grain).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_compositor_patch',
    description: 'Patch the active scene fremion.compositor/v1 sidecar non-destructively (enforces HTTP 403 agent guards and optional If-Match sequence).',
    inputSchema: {
      type: 'object',
      properties: {
        patch: { type: 'object', description: 'Partial fremion.compositor/v1 patch payload.' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['patch'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_compositor_add_layer',
    description: 'Append a new compositor layer non-destructively onto fremion.compositor/v1 using If-Match concurrency control.',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'object', description: 'New compositor layer object with unique safe id.' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['layer'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_compositor_add_mask',
    description: 'Append a new keyframed Bézier rotoscope mask non-destructively onto fremion.compositor/v1 using If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        mask: { type: 'object', description: 'New rotoscope mask object (id, keyframes with controlPoints, featherPx, fillRule, inverted).' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['mask'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_compositor_add_track',
    description: 'Append a new planar track (convex quads / non-singular homographies) non-destructively onto fremion.compositor/v1 using If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        track: { type: 'object', description: 'New planar track object (id, keyframes with convex quad / optional non-singular homography).' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['track'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_graph_get',
    description: 'Get the active scene fremion.graph/v1 procedural DAG sidecar document.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'studio_graph_patch',
    description: 'Patch the active scene fremion.graph/v1 sidecar non-destructively (enforces HTTP 403 agent guards and optional If-Match sequence; validateGraphSidecar defaults to strictOperators: false for custom-op sub-graphs).',
    inputSchema: {
      type: 'object',
      properties: {
        patch: { type: 'object', description: 'Partial fremion.graph/v1 patch payload.' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['patch'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_graph_add_node',
    description: 'Append a new DAG node (and optional edges connecting strictly into or from the new node; allows wiring into unconnected or multiple:true input ports; defaults to strictOperators: false for custom-op sub-graphs) non-destructively onto fremion.graph/v1 using If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        node: { type: 'object', description: 'New procedural graph node object with unique id and op.' },
        edges: { type: 'array', items: { type: 'object' }, description: 'Optional new edges connecting strictly into or from the new node (may wire from existing outputs or into unconnected / multiple:true input ports without modifying existing edges).' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['node'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_graph_validate_asset',
    description: 'Validate a reusable .fremion-graph.json sub-graph asset strictly via POST /api/graph/validate-asset (zero disk write).',
    inputSchema: {
      type: 'object',
      properties: {
        asset: { type: 'object', description: 'Candidate .fremion-graph.json asset payload.' },
      },
      required: ['asset'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_set_state_machine',
    description: 'Initialize or additively update a character stateMachine on fremion.motion/v2 using validateStateMachine + If-Match (human fields protected by HTTP 403).',
    inputSchema: {
      type: 'object',
      properties: {
        rigId: { type: 'string', minLength: 1, description: 'Target StickCharacterRig ID.' },
        stateMachine: { type: 'object', description: 'State machine definition or additive update.' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['rigId', 'stateMachine'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_character_retarget_landmarks',
    description: 'Run shipped retargetPoseStreamToMotion() on a landmark stream and persist the retargeted layer non-destructively into /api/motion via If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        rigId: { type: 'string', minLength: 1, description: 'Target StickCharacterRig ID.' },
        landmarkFrames: { type: 'array', items: { type: 'object' }, description: 'Strictly ascending [{ frame, landmarks }] stream (33-landmark MediaPipe array or named map).' },
        fps: { type: 'number', minimum: 1, maximum: 240, description: 'Source stream FPS.' },
        mapping: { type: 'object', description: 'Optional landmark-to-bone mapping override.' },
        options: { type: 'object', description: 'Optional retargetPoseStreamToMotion options (layerId, layerName, sourceRef, confidenceMin, expression, space, easing, maxKeyframes, epsilon, facing, savitzkyGolay, oneEuro, footLock, jointConstraints).' },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['rigId', 'landmarkFrames', 'fps'],
      additionalProperties: false,
    },
  },
  {
    name: 'studio_camera_apply_match_move',
    description: 'Run shipped exportMatchMoveToCameraSidecar() on planar track results and append the exported camera non-destructively into /api/camera via If-Match.',
    inputSchema: {
      type: 'object',
      properties: {
        trackResult: { type: 'object', description: 'Planar tracking / homography result ({ frames[], homographies[], or homography }).' },
        cameraId: { type: 'string', minLength: 1, description: 'Optional new cameraId (must not collide with an existing camera).' },
        width: { type: 'number', minimum: 1, maximum: 16384 },
        height: { type: 'number', minimum: 1, maximum: 16384 },
        focalMm: { type: 'number', minimum: 12, maximum: 300 },
        fovDeg: { type: 'number', minimum: 5, maximum: 160 },
        aspectRatio: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:5', '2.39:1'] },
        projection: { type: 'string', enum: ['2d', 'perspective3d', 'orthographic3d'] },
        name: { type: 'string', minLength: 1, maxLength: 80 },
        expectedSeq: { type: 'integer', minimum: 0, description: 'Optional expected sidecar seq sent via If-Match.' },
      },
      required: ['trackResult'],
      additionalProperties: false,
    },
  },
]);

export function parseMcpCliArgs(argv = []) {
  const opts = {
    url: process.env.FREMION_STUDIO_URL || null,
    agentToken: process.env.FREMION_AGENT_TOKEN || null,
    workspace: process.env.FREMION_WORKSPACE || null,
    registryPath: process.env.FREMION_SESSION_REGISTRY || null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') {
      opts.help = true;
      continue;
    }
    const readVal = (flag) => {
      const eq = tok.indexOf('=');
      if (eq !== -1) return tok.slice(eq + 1);
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}`);
      }
      return argv[++i];
    };
    if (tok === '--url' || tok.startsWith('--url=')) {
      opts.url = readVal('--url');
    } else if (tok === '--agent-token' || tok.startsWith('--agent-token=')) {
      opts.agentToken = readVal('--agent-token');
    } else if (tok === '--workspace' || tok.startsWith('--workspace=')) {
      opts.workspace = path.resolve(readVal('--workspace'));
    } else if (tok === '--registry' || tok.startsWith('--registry=')) {
      opts.registryPath = path.resolve(readVal('--registry'));
    } else {
      throw new Error(`Unknown option "${tok}" for fremion mcp`);
    }
  }
  return opts;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const MCP_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function normNfcId(val) {
  return typeof val === 'string' ? val.normalize('NFC').trim() : null;
}

function assertSafeJsonValue(val, label, seen = new WeakSet(), depth = 0) {
  if (depth > 64) {
    return `${label} exceeds maximum nesting depth (64)`;
  }
  if (val === null || val === undefined || typeof val !== 'object') return null;
  if (seen.has(val)) return `${label} contains a circular reference`;
  seen.add(val);
  try {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      return `${label} must not contain Symbol keys`;
    }
    if (Array.isArray(val)) {
      for (const key of Object.getOwnPropertyNames(val)) {
        if (key === 'length') continue;
        const desc = Object.getOwnPropertyDescriptor(val, key);
        if (desc.get !== undefined || desc.set !== undefined) {
          return `${label} contains accessor property "${key}"`;
        }
        if (!desc.enumerable) {
          return `${label} contains non-enumerable key "${key}"`;
        }
        if (MCP_FORBIDDEN_KEYS.has(key)) {
          return `${label} contains forbidden key "${key}"`;
        }
        const err = assertSafeJsonValue(val[key], `${label}[${key}]`, seen, depth + 1);
        if (err) return err;
      }
      return null;
    }
    if (!isPlainObject(val)) {
      return `${label} must contain plain JSON objects only`;
    }
    const seenNfc = new Set();
    for (const key of Object.getOwnPropertyNames(val)) {
      const desc = Object.getOwnPropertyDescriptor(val, key);
      if (desc.get !== undefined || desc.set !== undefined) {
        return `${label} contains accessor property "${key}"`;
      }
      if (!desc.enumerable) {
        return `${label} contains non-enumerable key "${key}"`;
      }
      const normKey = key.normalize('NFC');
      if (MCP_FORBIDDEN_KEYS.has(key) || MCP_FORBIDDEN_KEYS.has(normKey)) {
        return `${label} contains forbidden key "${key}"`;
      }
      if (seenNfc.has(normKey)) {
        return `${label} contains duplicate NFC key "${normKey}"`;
      }
      seenNfc.add(normKey);
      const err = assertSafeJsonValue(val[key], `${label}.${key}`, seen, depth + 1);
      if (err) return err;
    }
    return null;
  } finally {
    seen.delete(val);
  }
}

function stableEventKey(ev) {
  if (!isPlainObject(ev)) return '';
  const sorted = {};
  for (const k of Object.keys(ev).sort()) {
    const v = ev[k];
    sorted[k] = typeof v === 'string'
      ? (k === 'type' || k === 'name' ? v.normalize('NFC').trim() : v.normalize('NFC'))
      : (typeof v === 'number' && (Object.is(v, -0) || Math.abs(v) < 1e-12) ? 0 : v);
  }
  return JSON.stringify(sorted);
}

const ANON_LAYER_TRIM_KEYS = new Set(['boneGroup', 'mode', 'blendTreeId', 'clipId', 'actionId', 'expression']);

function stableCanonicalKey(val, propName = null) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'number') return Object.is(val, -0) || Math.abs(val) < 1e-12 ? '0' : String(val);
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'string') {
    const nfcVal = val.normalize('NFC');
    return JSON.stringify(propName && ANON_LAYER_TRIM_KEYS.has(propName) ? nfcVal.trim() : nfcVal);
  }
  if (Array.isArray(val)) return `[${val.map((item) => stableCanonicalKey(item)).join(',')}]`;
  if (isPlainObject(val)) {
    const parts = [];
    for (const k of Object.keys(val).sort()) {
      if (val[k] === undefined) continue;
      const nk = k.normalize('NFC');
      parts.push(`${JSON.stringify(nk)}:${stableCanonicalKey(val[k], nk)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(String(val));
}

function mergeAdditiveStateMachine(oldSm, incoming) {
  if (!isPlainObject(oldSm)) {
    return { merged: incoming, skipLocalValidation: false, hasExistingOverride: false };
  }
  if (!isPlainObject(incoming)) {
    return { merged: incoming, skipLocalValidation: true, hasExistingOverride: true };
  }
  const merged = JSON.parse(JSON.stringify(oldSm));
  let skipLocalValidation = false;
  let hasExistingOverride = false;

  for (const scalarKey of ['id', 'enabled', 'seed', 'fps', 'durationFrames']) {
    if (Object.hasOwn(incoming, scalarKey) && incoming[scalarKey] !== undefined) {
      merged[scalarKey] = incoming[scalarKey];
      if (!Object.hasOwn(oldSm, scalarKey) || stableCanonicalKey(oldSm[scalarKey]) !== stableCanonicalKey(incoming[scalarKey])) {
        hasExistingOverride = true;
      }
    }
  }

  for (const listKey of ['states', 'transitions']) {
    if (!Object.hasOwn(incoming, listKey) || incoming[listKey] === undefined) continue;
    if (!Array.isArray(incoming[listKey])) {
      merged[listKey] = incoming[listKey];
      skipLocalValidation = true;
      hasExistingOverride = true;
      continue;
    }
    const existingList = Array.isArray(merged[listKey]) ? merged[listKey] : [];
    const existingIdxById = new Map(existingList.map((it, idx) => [normNfcId(it?.id), idx]));
    const seenIncoming = new Set();
    let hasDupOnExisting = false;
    for (const it of incoming[listKey]) {
      if (!isPlainObject(it)) continue;
      const iid = normNfcId(it.id);
      if (!iid) continue;
      if (seenIncoming.has(iid) && existingIdxById.has(iid)) {
        hasDupOnExisting = true;
        break;
      }
      seenIncoming.add(iid);
    }
    if (hasDupOnExisting) {
      merged[listKey] = incoming[listKey];
      skipLocalValidation = true;
      hasExistingOverride = true;
      continue;
    }
    const nextList = existingList.slice();
    for (const it of incoming[listKey]) {
      if (isPlainObject(it)) {
        const iid = normNfcId(it.id);
        if (iid && existingIdxById.has(iid)) {
          const prevIdx = existingIdxById.get(iid);
          const prevItem = existingList[prevIdx];
          let cmpPrev = prevItem;
          let cmpNext = it;
          if (listKey === 'states' && isPlainObject(prevItem) && isPlainObject(it)) {
            cmpPrev = { ...prevItem };
            cmpNext = { ...it };
            for (const nullDefKey of ['clipId', 'actionId']) {
              if (cmpPrev[nullDefKey] === undefined) cmpPrev[nullDefKey] = null;
              if (cmpNext[nullDefKey] === undefined) cmpNext[nullDefKey] = null;
            }
          }
          if (stableCanonicalKey(cmpPrev) !== stableCanonicalKey(cmpNext)) {
            hasExistingOverride = true;
          }
          nextList[prevIdx] = it;
          continue;
        }
      }
      nextList.push(it);
    }
    merged[listKey] = nextList;
  }

  if (Object.hasOwn(incoming, 'params') && incoming.params !== undefined) {
    if (!isPlainObject(incoming.params)) {
      merged.params = incoming.params;
      skipLocalValidation = true;
      hasExistingOverride = true;
    } else {
      const oldParams = isPlainObject(merged.params) ? merged.params : {};
      const nextParams = { ...oldParams };
      const seenIncoming = new Set();
      let hasDupOnExisting = false;
      for (const k of Object.keys(incoming.params)) {
        const nk = k.normalize('NFC').trim();
        if (Object.hasOwn(oldParams, nk)) {
          if (seenIncoming.has(nk) || k !== nk) {
            hasExistingOverride = true;
            hasDupOnExisting = true;
            break;
          }
          if (incoming.params[k] !== undefined && stableCanonicalKey(oldParams[nk]) !== stableCanonicalKey(incoming.params[k])) {
            hasExistingOverride = true;
          }
        }
        seenIncoming.add(nk);
      }
      if (hasDupOnExisting) {
        merged.params = { ...oldParams, ...incoming.params };
        skipLocalValidation = true;
      } else {
        for (const k of Object.keys(incoming.params)) {
          if (incoming.params[k] !== undefined) {
            nextParams[k] = incoming.params[k];
          }
        }
        merged.params = nextParams;
      }
    }
  }

  if (Object.hasOwn(incoming, 'blendTrees') && incoming.blendTrees !== undefined) {
    const oldBt = merged.blendTrees;
    const incBt = incoming.blendTrees;
    if (Array.isArray(incBt) && (oldBt === undefined || Array.isArray(oldBt))) {
      const existingList = Array.isArray(oldBt) ? oldBt : [];
      const existingIdxById = new Map(existingList.map((bt, idx) => [normNfcId(bt?.id), idx]));
      const seenIncoming = new Set();
      let hasDupOnExisting = false;
      for (let i = 0; i < incBt.length; i += 1) {
        const bt = incBt[i];
        if (!isPlainObject(bt)) continue;
        const btId = bt.id !== undefined ? normNfcId(bt.id) : `bt_${i}`;
        if (btId && seenIncoming.has(btId) && existingIdxById.has(btId)) {
          hasDupOnExisting = true;
          break;
        }
        if (btId) seenIncoming.add(btId);
      }
      if (hasDupOnExisting) {
        merged.blendTrees = incBt;
        skipLocalValidation = true;
        hasExistingOverride = true;
      } else {
        const nextList = existingList.slice();
        for (let i = 0; i < incBt.length; i += 1) {
          const bt = incBt[i];
          if (isPlainObject(bt)) {
            const btId = bt.id !== undefined ? normNfcId(bt.id) : `bt_${i}`;
            if (btId && existingIdxById.has(btId)) {
              const prevIdx = existingIdxById.get(btId);
              if (stableCanonicalKey(existingList[prevIdx]) !== stableCanonicalKey(bt)) {
                hasExistingOverride = true;
              }
              nextList[prevIdx] = bt;
              continue;
            }
          }
          nextList.push(bt);
        }
        merged.blendTrees = nextList;
      }
    } else if (isPlainObject(incBt) && (oldBt === undefined || isPlainObject(oldBt))) {
      const existingObj = isPlainObject(oldBt) ? oldBt : {};
      const seenIncoming = new Set();
      let hasDupOnExisting = false;
      for (const k of Object.keys(incBt)) {
        const nk = k.normalize('NFC').trim();
        if (Object.hasOwn(existingObj, nk)) {
          if (seenIncoming.has(nk) || k !== nk) {
            hasExistingOverride = true;
            hasDupOnExisting = true;
            break;
          }
          if (incBt[k] !== undefined && stableCanonicalKey(existingObj[nk]) !== stableCanonicalKey(incBt[k])) {
            hasExistingOverride = true;
          }
        }
        seenIncoming.add(nk);
      }
      if (hasDupOnExisting) {
        merged.blendTrees = { ...existingObj, ...incBt };
        skipLocalValidation = true;
      } else {
        const nextObj = { ...existingObj };
        for (const k of Object.keys(incBt)) {
          if (incBt[k] !== undefined) nextObj[k] = incBt[k];
        }
        merged.blendTrees = nextObj;
      }
    } else {
      merged.blendTrees = incBt;
      skipLocalValidation = true;
      hasExistingOverride = true;
    }
  }

  if (Object.hasOwn(incoming, 'layers') && incoming.layers !== undefined) {
    if (!Array.isArray(incoming.layers)) {
      merged.layers = incoming.layers;
      skipLocalValidation = true;
      hasExistingOverride = true;
    } else {
      const existingList = Array.isArray(merged.layers) ? merged.layers : [];
      const existingIdxById = new Map();
      const anonCounts = new Map();
      for (let i = 0; i < existingList.length; i += 1) {
        const lid = normNfcId(existingList[i]?.id);
        if (lid) {
          existingIdxById.set(lid, i);
        } else if (isPlainObject(existingList[i])) {
          const ak = stableCanonicalKey(existingList[i]);
          anonCounts.set(ak, (anonCounts.get(ak) || 0) + 1);
        }
      }
      const seenIncoming = new Set();
      let hasDupOnExisting = false;
      for (const layer of incoming.layers) {
        if (!isPlainObject(layer)) continue;
        const lid = normNfcId(layer.id);
        if (lid && seenIncoming.has(lid) && existingIdxById.has(lid)) {
          hasDupOnExisting = true;
          break;
        }
        if (lid) seenIncoming.add(lid);
      }
      if (hasDupOnExisting) {
        merged.layers = incoming.layers;
        skipLocalValidation = true;
        hasExistingOverride = true;
      } else {
        const nextList = existingList.slice();
        for (const layer of incoming.layers) {
          if (isPlainObject(layer)) {
            const lid = normNfcId(layer.id);
            if (lid && existingIdxById.has(lid)) {
              const prevIdx = existingIdxById.get(lid);
              if (stableCanonicalKey(existingList[prevIdx]) !== stableCanonicalKey(layer)) {
                hasExistingOverride = true;
              }
              nextList[prevIdx] = layer;
              continue;
            }
            // Anonymous layers (no id) are deduplicated by canonical value; distinct anonymous layers are appended.
            if (!lid) {
              const ak = stableCanonicalKey(layer);
              const cnt = anonCounts.get(ak) || 0;
              if (cnt > 0) {
                anonCounts.set(ak, cnt - 1);
                continue;
              }
            }
          }
          nextList.push(layer);
        }
        merged.layers = nextList;
      }
    }
  }

  if (Object.hasOwn(incoming, 'triggers') && incoming.triggers !== undefined) {
    if (!Array.isArray(incoming.triggers)) {
      merged.triggers = incoming.triggers;
      skipLocalValidation = true;
      hasExistingOverride = true;
    } else {
      const existingSet = new Set(Array.isArray(merged.triggers) ? merged.triggers.map((t) => normNfcId(t)) : []);
      const seenIncoming = new Set();
      let hasDupOnExisting = false;
      for (const t of incoming.triggers) {
        const nt = normNfcId(t);
        if (nt && seenIncoming.has(nt) && existingSet.has(nt)) {
          hasDupOnExisting = true;
          break;
        }
        if (nt) seenIncoming.add(nt);
      }
      if (hasDupOnExisting) {
        merged.triggers = incoming.triggers;
        skipLocalValidation = true;
        hasExistingOverride = true;
      } else {
        const nextTriggers = Array.isArray(merged.triggers) ? merged.triggers.slice() : [];
        for (const t of incoming.triggers) {
          const nt = normNfcId(t);
          if (nt && existingSet.has(nt)) continue;
          if (nt) existingSet.add(nt);
          nextTriggers.push(t);
        }
        merged.triggers = nextTriggers;
      }
    }
  }

  if (Object.hasOwn(incoming, 'events') && incoming.events !== undefined) {
    if (!Array.isArray(incoming.events)) {
      merged.events = incoming.events;
      skipLocalValidation = true;
      hasExistingOverride = true;
    } else {
      const existingEvents = Array.isArray(merged.events) ? merged.events.slice() : [];
      const remainingCounts = new Map();
      for (const ev of existingEvents) {
        const k = stableEventKey(ev);
        remainingCounts.set(k, (remainingCounts.get(k) || 0) + 1);
      }
      for (const ev of incoming.events) {
        const k = stableEventKey(ev);
        const cnt = remainingCounts.get(k) || 0;
        if (cnt > 0) {
          remainingCounts.set(k, cnt - 1);
          continue;
        }
        existingEvents.push(ev);
      }
      merged.events = existingEvents;
    }
  }

  return { merged, skipLocalValidation, hasExistingOverride };
}

function formatIfMatch(seq) {
  return `"${seq}"`;
}

function allocateUniqueSafeId(existingIds, baseId) {
  if (!existingIds.has(baseId)) return baseId;
  let idx = 2;
  while (existingIds.has(`${baseId}_${idx}`)) idx += 1;
  return `${baseId}_${idx}`;
}

export function validateToolArgsAgainstSchema(value, schema, label = 'arguments') {
  if (!schema || typeof schema !== 'object') return null;

  if (Array.isArray(schema.oneOf)) {
    const errors = [];
    for (const branch of schema.oneOf) {
      const err = validateToolArgsAgainstSchema(value, branch, label);
      if (!err) return null;
      errors.push(err);
    }
    return `${label} does not match any allowed schema (${errors.join('; ')})`;
  }

  if (schema.type === 'object') {
    if (!isPlainObject(value)) {
      return `${label} must be an object`;
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return `${label} must not contain Symbol keys`;
    }
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          return `${label}.${reqKey} is required`;
        }
      }
    }
    const seenNfc = new Set();
    for (const key of Object.getOwnPropertyNames(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc.get !== undefined || desc.set !== undefined) {
        return `${label} contains accessor property "${key}"`;
      }
      if (!desc.enumerable) {
        return `${label} contains non-enumerable key "${key}"`;
      }
      const normKey = key.normalize('NFC');
      if (MCP_FORBIDDEN_KEYS.has(key) || MCP_FORBIDDEN_KEYS.has(normKey)) {
        return `${label} contains forbidden key "${key}"`;
      }
      if (seenNfc.has(normKey)) {
        return `${label} contains duplicate NFC key "${normKey}"`;
      }
      seenNfc.add(normKey);
      if (!Object.hasOwn(props, key)) {
        if (schema.additionalProperties === false) {
          return `Unknown argument "${key}" in ${label}`;
        }
        const safeErr = assertSafeJsonValue(value[key], `${label}.${key}`);
        if (safeErr) return safeErr;
        continue;
      }
      if (value[key] === undefined) continue;
      const err = validateToolArgsAgainstSchema(value[key], props[key], `${label}.${key}`);
      if (err) return err;
    }
    return null;
  }

  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      return `${label} must be an array`;
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return `${label} must not contain Symbol keys`;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (key === 'length') continue;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc.get !== undefined || desc.set !== undefined) {
        return `${label} contains accessor property "${key}"`;
      }
      if (!desc.enumerable) {
        return `${label} contains non-enumerable key "${key}"`;
      }
      const normKey = key.normalize('NFC');
      if (MCP_FORBIDDEN_KEYS.has(key) || MCP_FORBIDDEN_KEYS.has(normKey)) {
        return `${label} contains forbidden key "${key}"`;
      }
      const isArrayIndex = /^(0|[1-9]\d*)$/.test(key) && Number(key) < value.length;
      if (!schema.items || !isArrayIndex) {
        const safeErr = assertSafeJsonValue(value[key], `${label}[${key}]`);
        if (safeErr) return safeErr;
      }
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const err = validateToolArgsAgainstSchema(value[i], schema.items, `${label}[${i}]`);
        if (err) return err;
      }
    }
    return null;
  }

  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') {
      return `${label} must be a boolean, got ${typeof value}`;
    }
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') {
      return `${label} must be a string, got ${typeof value}`;
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      return `${label} must have length >= ${schema.minLength}`;
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return `${label} must have length <= ${schema.maxLength}`;
    }
  } else if (schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return `${label} must be an integer, got ${typeof value === 'number' ? value : typeof value}`;
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      return `${label} must be >= ${schema.minimum}, got ${value}`;
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      return `${label} must be <= ${schema.maximum}, got ${value}`;
    }
  } else if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `${label} must be a finite number, got ${typeof value === 'number' ? value : typeof value}`;
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      return `${label} must be >= ${schema.minimum}, got ${value}`;
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      return `${label} must be <= ${schema.maximum}, got ${value}`;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `${label} must be one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`;
  }

  return null;
}

export function createMcpDispatcher(cliOpts = {}) {
  let initialized = false;

  async function resolveConnection() {
    let url = cliOpts.url ? String(cliOpts.url).replace(/\/+$/, '') : null;
    let agentToken = cliOpts.agentToken || null;
    let csrfToken = null;

    if (!url || !agentToken) {
      const session = await discoverStudioSession(
        {
          url: url || undefined,
          workspaceRoot: cliOpts.workspace || undefined,
        },
        {
          registryPath: cliOpts.registryPath || undefined,
        },
      );
      if (session) {
        url = url || session.url;
        agentToken = agentToken || session.agentToken || null;
        csrfToken = session.csrfToken || null;
      }
    }

    if (!url) {
      throw new Error(
        'No active Fremion Studio session discovered. Start Studio (`fremion studio <scene>`) or pass `--url` & `--agent-token`.',
      );
    }

    return { url: url.replace(/\/+$/, ''), agentToken, csrfToken };
  }

  async function studioRequest(method, apiPath, body = null, { expectBinary = false, headers: extraHeaders = null } = {}) {
    const conn = await resolveConnection();
    const targetUrl = `${conn.url}${apiPath}`;
    const headers = {};
    if (conn.agentToken) {
      headers['X-Fremion-Agent-Token'] = conn.agentToken;
    } else if (conn.csrfToken) {
      headers['X-Fremion-Token'] = conn.csrfToken;
    }
    if (extraHeaders && typeof extraHeaders === 'object') {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null) {
          headers[k] = String(v);
        }
      }
    }
    let reqBody;
    if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      reqBody = JSON.stringify(body);
    }

    const res = await fetch(targetUrl, {
      method,
      headers,
      body: reqBody,
    });

    if (expectBinary) {
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`HTTP ${res.status} ${apiPath}: ${text}`);
      }
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const mediaType = contentType.split(';')[0].trim();
      if (mediaType !== 'image/png') {
        throw new Error(`Expected image/png response from ${apiPath}, got "${contentType || 'missing'}"`);
      }
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.byteLength < PNG_MAGIC.byteLength || !buf.subarray(0, PNG_MAGIC.byteLength).equals(PNG_MAGIC)) {
        throw new Error(`Response from ${apiPath} is not a valid PNG image (invalid magic bytes)`);
      }
      return buf;
    }

    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      const errMsg = parsed?.error || `HTTP ${res.status}`;
      throw new Error(`Studio API error (${res.status}) on ${method} ${apiPath}: ${errMsg}`);
    }
    return parsed;
  }

  async function executeTool(name, args = {}) {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

    switch (name) {
      case 'studio_status': {
        const [health, platform] = await Promise.all([
          studioRequest('GET', '/api/health'),
          studioRequest('GET', '/api/desktop/platform'),
        ]);
        return { content: [{ type: 'text', text: JSON.stringify({ health, platform }, null, 2) }] };
      }

      case 'studio_get_scene': {
        const data = await studioRequest('GET', '/api/scene');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_seek_frame': {
        const data = await studioRequest('POST', '/api/collab/seek', {
          frame: a.frame,
          ...(a.note !== undefined ? { note: a.note } : {}),
          author: { role: 'agent', name: a.authorName || 'fremion-mcp-agent' },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_capture_frame': {
        const frame = a.frame ?? 0;
        const png = await studioRequest('GET', `/api/collab/frame.png?frame=${encodeURIComponent(String(frame))}`, null, {
          expectBinary: true,
        });
        return {
          content: [
            { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: `Captured frame ${frame} (${png.byteLength} bytes PNG)` },
          ],
        };
      }

      case 'studio_get_collab_state': {
        const data = await studioRequest('GET', '/api/collab/state');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_list_annotations': {
        const qs = new URLSearchParams();
        if (a.status) qs.set('status', a.status);
        if (a.category) qs.set('category', a.category);
        if (a.nodeId) qs.set('nodeId', a.nodeId);
        if (a.frame !== undefined) qs.set('frame', String(a.frame));
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const data = await studioRequest('GET', `/api/collab/annotations${suffix}`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_add_annotation': {
        const data = await studioRequest('POST', '/api/collab/annotations', {
          author: { role: 'agent', name: a.authorName || 'fremion-mcp-agent' },
          frame: a.frame,
          text: a.text,
          category: a.category || 'general',
          ...(a.nodeId !== undefined ? { nodeId: a.nodeId } : {}),
          ...(a.worldX !== undefined ? { worldX: a.worldX } : {}),
          ...(a.worldY !== undefined ? { worldY: a.worldY } : {}),
          ...(a.timeSec !== undefined ? { timeSec: a.timeSec } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_update_annotation': {
        if (!a.id) throw new Error('studio_update_annotation requires "id"');
        const patch = {};
        for (const k of ['status', 'text', 'category', 'frame', 'worldX', 'worldY', 'nodeId']) {
          if (a[k] !== undefined) patch[k] = a[k];
        }
        const data = await studioRequest('PATCH', `/api/collab/annotations/${encodeURIComponent(a.id)}`, patch);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_reply_annotation': {
        if (!a.id) throw new Error('studio_reply_annotation requires "id"');
        const data = await studioRequest('POST', `/api/collab/annotations/${encodeURIComponent(a.id)}/reply`, {
          author: { role: 'agent', name: a.authorName || 'fremion-mcp-agent' },
          text: a.text,
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_list_proposals': {
        const qs = new URLSearchParams();
        if (a.status) qs.set('status', a.status);
        if (a.target) qs.set('target', a.target);
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const data = await studioRequest('GET', `/api/collab/proposals${suffix}`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_propose_patch': {
        const data = await studioRequest('POST', '/api/collab/proposals', {
          author: { role: 'agent', name: a.authorName || 'fremion-mcp-agent' },
          title: a.title,
          rationale: a.rationale || '',
          target: a.target,
          patch: a.patch,
          previewSummary: a.previewSummary || '',
          ...(a.annotationId !== undefined ? { annotationId: a.annotationId } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_post_message': {
        const data = await studioRequest('POST', '/api/collab/messages', {
          author: { role: 'agent', name: a.authorName || 'fremion-mcp-agent' },
          text: a.text,
          kind: a.kind || 'chat',
          ...(a.refs !== undefined ? { refs: a.refs } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_set_presence': {
        const data = await studioRequest('POST', '/api/collab/presence', {
          id: a.id,
          role: 'agent',
          name: a.name,
          activeFrame: a.activeFrame ?? 0,
          ...(a.activeNodeId !== undefined ? { activeNodeId: a.activeNodeId } : {}),
          status: a.status || 'inspecting',
          ...(a.capabilities !== undefined ? { capabilities: a.capabilities } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_run_audit': {
        const mode = a.mode === undefined ? 'geometry' : a.mode;
        if (mode !== 'geometry' && mode !== 'full') {
          throw new Error(`Invalid audit mode "${mode}"; expected "geometry" or "full"`);
        }
        const data = await studioRequest('POST', '/api/audit', { mode });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_auto_repair_propose': {
        const data = await studioRequest('POST', '/api/collab/auto-repair', {
          ...(a.frames !== undefined ? { frames: a.frames } : {}),
          autoApply: a.autoApply ?? false,
          author: { role: 'agent', name: a.authorName || 'fremion-auto-repair' },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_list_assets': {
        const data = await studioRequest('GET', '/api/assets');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_create_scene': {
        const data = await studioRequest('POST', '/api/project/create', {
          template: a.template || 'blank',
          name: a.name,
          ...(a.title !== undefined ? { title: a.title } : {}),
          ...(a.subdir !== undefined ? { subdir: a.subdir } : {}),
          ...(a.relPath !== undefined ? { relPath: a.relPath } : {}),
          overwrite: a.overwrite ?? false,
          select: a.select ?? false,
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_export_mp4': {
        const data = await studioRequest('POST', '/api/render', {
          mode: 'mp4',
          ...(a.outPath !== undefined ? { outPath: a.outPath } : {}),
          ...(a.crf !== undefined ? { crf: a.crf } : {}),
          ...(a.proxy !== undefined ? { proxy: a.proxy } : {}),
          ...(a.chunks !== undefined ? { chunks: a.chunks } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_board_get': {
        const data = await studioRequest('GET', '/api/board');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_board_draw': {
        const data = await studioRequest('POST', '/api/board/draw', {
          elements: a.elements ?? [],
          ...(a.deleteIds !== undefined ? { deleteIds: a.deleteIds } : {}),
          ...(a.addFrame !== undefined ? { addFrame: a.addFrame } : {}),
          draft: a.draft ?? true,
          author: { role: 'agent', name: a.authorName || 'fremion-mcp-agent' },
          ...(a.note !== undefined ? { note: a.note } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_board_capture_png': {
        const frame = a.frame !== undefined && a.frame !== null ? String(a.frame) : 'all';
        const qs = new URLSearchParams({ frame });
        if (a.width !== undefined) qs.set('width', String(a.width));
        if (a.height !== undefined) qs.set('height', String(a.height));
        const png = await studioRequest('GET', `/api/board/capture.png?${qs.toString()}`, null, {
          expectBinary: true,
        });
        return {
          content: [
            { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
            {
              type: 'text',
              text: `Captured storyboard frame "${frame}" (${png.byteLength} bytes PNG${a.width && a.height ? `, ${a.width}x${a.height}` : ''})`,
            },
          ],
        };
      }

      case 'studio_board_compile': {
        if (!a.outPath) throw new Error('studio_board_compile requires "outPath"');
        const data = await studioRequest('POST', '/api/board/compile', {
          outPath: a.outPath,
          overwrite: a.overwrite ?? false,
          ...(a.includeDrafts !== undefined ? { includeDrafts: a.includeDrafts } : {}),
          ...(a.id !== undefined ? { id: a.id } : {}),
          ...(a.fps !== undefined ? { fps: a.fps } : {}),
          ...(a.width !== undefined ? { width: a.width } : {}),
          ...(a.height !== undefined ? { height: a.height } : {}),
          ...(a.durationInFrames !== undefined ? { durationInFrames: a.durationInFrames } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_project_list': {
        const qs = new URLSearchParams();
        if (a.includeArchived === false) qs.set('archived', '0');
        if (a.includeLegacyScenes === false) qs.set('legacy', '0');
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const data = await studioRequest('GET', `/api/projects${suffix}`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_project_create': {
        const data = await studioRequest('POST', '/api/projects', {
          ...(a.slug !== undefined ? { slug: a.slug } : {}),
          title: a.title,
          ...(a.description !== undefined ? { description: a.description } : {}),
          ...(a.template !== undefined ? { template: a.template } : {}),
          ...(a.aspect !== undefined ? { aspect: a.aspect } : {}),
          ...(a.fps !== undefined ? { fps: a.fps } : {}),
          ...(a.locale !== undefined ? { locale: a.locale } : {}),
          ...(a.tags !== undefined ? { tags: a.tags } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_project_open': {
        const pid = encodeURIComponent(a.projectId);
        const data = await studioRequest('POST', `/api/projects/${pid}/open`, {
          ...(a.scenePath !== undefined ? { scenePath: a.scenePath } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_project_checkpoint': {
        const pid = encodeURIComponent(a.projectId);
        const action = a.action || 'create';
        let data;
        if (action === 'list') {
          data = await studioRequest('GET', `/api/projects/${pid}/checkpoints`);
        } else if (action === 'diff') {
          if (!a.fromId) {
            const err = new Error('studio_project_checkpoint action="diff" requires "fromId"');
            err.code = -32602;
            throw err;
          }
          const qs = new URLSearchParams({ from: a.fromId, to: a.toId || 'working' });
          data = await studioRequest('GET', `/api/projects/${pid}/checkpoints/diff?${qs.toString()}`);
        } else if (action === 'restore') {
          if (!a.checkpointId) {
            const err = new Error('studio_project_checkpoint action="restore" requires "checkpointId"');
            err.code = -32602;
            throw err;
          }
          data = await studioRequest('POST', `/api/projects/${pid}/checkpoints/restore`, {
            checkpointId: a.checkpointId,
          });
        } else {
          data = await studioRequest('POST', `/api/projects/${pid}/checkpoints`, {
            ...(a.name !== undefined ? { name: a.name } : {}),
            ...(a.note !== undefined ? { note: a.note } : {}),
          });
        }
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_project_integrity': {
        const pid = encodeURIComponent(a.projectId);
        const data = await studioRequest('GET', `/api/projects/${pid}/integrity`);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_project_package': {
        const pid = encodeURIComponent(a.projectId);
        const data = await studioRequest('POST', `/api/projects/${pid}/package`, {
          dryRun: a.dryRun === true,
          ...(a.outPath !== undefined ? { outPath: a.outPath } : {}),
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_get_rig': {
        const data = await studioRequest('GET', '/api/motion/rigs');
        if (a.rigId) {
          const rig = Array.isArray(data.rigs) ? data.rigs.find((r) => r.rigId === a.rigId) : null;
          const character = Array.isArray(data.characters) ? data.characters.find((c) => c.rigId === a.rigId || c.id === a.rigId) : null;
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({ ...data, rig: rig || null, character: character || null, rigs: rig ? [rig] : [], characters: character ? [character] : [] }, null, 2),
            }],
          };
        }
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_set_pose': {
        const rid = encodeURIComponent(a.rigId);
        const body = {};
        for (const k of ['pose', 'expression', 'facing', 'fps', 'mirrorLR', 'space', 'lookAt', 'ikTargets']) {
          if (a[k] !== undefined) body[k] = a[k];
        }
        const data = await studioRequest('POST', `/api/motion/characters/${rid}/pose`, body);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_add_keyframe': {
        const body = { rigId: a.rigId, frame: a.frame };
        for (const k of ['layerId', 'pose', 'expression', 'facing', 'easing', 'lookAt', 'ikTargets']) {
          if (a[k] !== undefined) body[k] = a[k];
        }
        const data = await studioRequest('POST', '/api/motion/keyframes', body);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_apply_action': {
        const body = { rigId: a.rigId, actionId: a.actionId };
        for (const k of ['name', 'startFrame', 'durationFrames', 'speed', 'trimIn', 'trimOut', 'loop', 'reverse', 'blendInFrames', 'blendOutFrames', 'weight', 'mode', 'boneGroup']) {
          if (a[k] !== undefined) body[k] = a[k];
        }
        const data = await studioRequest('POST', '/api/motion/clips', body);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_save_pose': {
        const body = { name: a.name, pose: a.pose, scope: a.scope || 'project' };
        for (const k of ['id', 'category', 'tags', 'expression']) {
          if (a[k] !== undefined) body[k] = a[k];
        }
        const data = await studioRequest('POST', '/api/motion/poses', body);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_capture_preview': {
        const frame = a.frame ?? 0;
        const png = await studioRequest('POST', '/api/motion/preview.png', {
          frame,
          ...(a.rigId !== undefined ? { rigId: a.rigId } : {}),
        }, { expectBinary: true });
        return {
          content: [
            { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: `Captured character motion preview frame ${frame}${a.rigId ? ` (rig ${a.rigId})` : ''} (${png.byteLength} bytes PNG)` },
          ],
        };
      }

      case 'studio_compositor_get': {
        const data = await studioRequest('GET', '/api/compositor');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_compositor_patch': {
        const headers = a.expectedSeq !== undefined ? { 'If-Match': formatIfMatch(a.expectedSeq) } : null;
        const data = await studioRequest('PATCH', '/api/compositor', a.patch, { headers });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_compositor_add_layer': {
        const layerId = normNfcId(a.layer.id);
        if (!layerId) throw new Error('studio_compositor_add_layer requires layer.id (non-empty string)');
        const currentRes = await studioRequest('GET', '/api/compositor');
        const current = currentRes.compositor;
        if (current.layers.some((l) => normNfcId(l.id) === layerId)) {
          throw new Error(`Compositor layer "${layerId}" already exists; choose a unique id`);
        }
        const merged = mergeCompositorPatch(current, { layers: [...current.layers, a.layer] });
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const data = await studioRequest('PATCH', '/api/compositor', { layers: merged.layers }, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_compositor_add_mask': {
        const maskId = normNfcId(a.mask.id);
        if (!maskId) throw new Error('studio_compositor_add_mask requires mask.id (non-empty string)');
        const currentRes = await studioRequest('GET', '/api/compositor');
        const current = currentRes.compositor;
        if (current.masks.some((m) => normNfcId(m.id) === maskId)) {
          throw new Error(`Compositor mask "${maskId}" already exists; choose a unique id`);
        }
        const merged = mergeCompositorPatch(current, { masks: [...current.masks, a.mask] });
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const data = await studioRequest('PATCH', '/api/compositor', { masks: merged.masks }, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_compositor_add_track': {
        const trackId = normNfcId(a.track.id);
        if (!trackId) throw new Error('studio_compositor_add_track requires track.id (non-empty string)');
        const currentRes = await studioRequest('GET', '/api/compositor');
        const current = currentRes.compositor;
        if (current.tracks.some((tr) => normNfcId(tr.id) === trackId)) {
          throw new Error(`Compositor track "${trackId}" already exists; choose a unique id`);
        }
        const merged = mergeCompositorPatch(current, { tracks: [...current.tracks, a.track] });
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const data = await studioRequest('PATCH', '/api/compositor', { tracks: merged.tracks }, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_graph_get': {
        const data = await studioRequest('GET', '/api/graph');
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_graph_patch': {
        const headers = a.expectedSeq !== undefined ? { 'If-Match': formatIfMatch(a.expectedSeq) } : null;
        const data = await studioRequest('PATCH', '/api/graph', a.patch, { headers });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_graph_add_node': {
        const newNodeId = normNfcId(a.node.id);
        if (!newNodeId) throw new Error('studio_graph_add_node requires node.id (non-empty string)');
        const currentRes = await studioRequest('GET', '/api/graph');
        const current = currentRes.graph;
        if (current.nodes.some((n) => normNfcId(n.id) === newNodeId)) {
          throw new Error(`Graph node "${newNodeId}" already exists; choose a unique id`);
        }
        const existingEdgeIds = new Set(current.edges.map((e) => normNfcId(e.id)));
        const newEdges = Array.isArray(a.edges) ? a.edges : [];
        const seenNewEdgeIds = new Set();
        for (let i = 0; i < newEdges.length; i += 1) {
          const edge = newEdges[i];
          const eid = normNfcId(edge.id);
          if (!eid) throw new Error(`edges[${i}].id must be a non-empty string`);
          if (existingEdgeIds.has(eid) || seenNewEdgeIds.has(eid)) {
            throw new Error(`Graph edge "${eid}" already exists; choose a unique id`);
          }
          seenNewEdgeIds.add(eid);
          const fromId = normNfcId(edge.fromNode);
          const toId = normNfcId(edge.toNode);
          if (fromId !== newNodeId && toId !== newNodeId) {
            throw new Error(`Edge "${eid}" must connect into or from the new node "${newNodeId}" (got ${fromId} -> ${toId})`);
          }
        }
        const patch = {
          nodes: [...current.nodes, a.node],
          ...(newEdges.length > 0 ? { edges: [...current.edges, ...newEdges] } : {}),
        };
        const merged = mergeGraphPatch(current, patch);
        const body = {
          nodes: merged.nodes,
          ...(newEdges.length > 0 ? { edges: merged.edges } : {}),
        };
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const data = await studioRequest('PATCH', '/api/graph', body, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_graph_validate_asset': {
        const data = await studioRequest('POST', '/api/graph/validate-asset', { asset: a.asset });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_set_state_machine': {
        const rigId = normNfcId(a.rigId);
        if (!rigId) throw new Error('studio_character_set_state_machine requires a non-empty rigId');
        const currentRes = await studioRequest('GET', '/api/motion');
        const current = currentRes.motion;
        const existingChar = current.characters.find((c) => normNfcId(c.rigId) === rigId || normNfcId(c.id) === rigId) || null;
        let nextSm;
        if (!existingChar || existingChar.stateMachine === null) {
          nextSm = validateStateMachine(a.stateMachine, 'stateMachine');
        } else {
          const { merged, skipLocalValidation, hasExistingOverride } = mergeAdditiveStateMachine(existingChar.stateMachine, a.stateMachine);
          if (skipLocalValidation) {
            nextSm = merged;
          } else {
            try {
              nextSm = validateStateMachine(merged, 'stateMachine');
            } catch (err) {
              if (!hasExistingOverride) throw err;
              // Forward conflicts touching human-authored stateMachine keys/items so the server guard returns 403.
              nextSm = merged;
            }
          }
        }
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const data = await studioRequest('POST', `/api/motion/characters/${encodeURIComponent(rigId)}/pose`, {
          stateMachine: nextSm,
        }, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'studio_character_retarget_landmarks': {
        const rigId = normNfcId(a.rigId);
        if (!rigId) throw new Error('studio_character_retarget_landmarks requires a non-empty rigId');
        const currentRes = await studioRequest('GET', '/api/motion');
        const current = currentRes.motion;
        const existingChar = current.characters.find((c) => normNfcId(c.rigId) === rigId || normNfcId(c.id) === rigId) || null;
        const rawOpts = isPlainObject(a.options) ? { ...a.options } : {};
        delete rawOpts.seq;
        const hasExplicitLayerId = rawOpts.layerId !== undefined;
        let layerId = hasExplicitLayerId ? normNfcId(rawOpts.layerId) : 'retarget_base';
        if (!layerId) throw new Error('options.layerId must be a non-empty string');
        if (existingChar) {
          const existingLayerIds = new Set(existingChar.layers.map((l) => normNfcId(l.id)));
          if (hasExplicitLayerId && existingLayerIds.has(layerId)) {
            throw new Error(`Motion layer "${layerId}" already exists on "${existingChar.rigId}"; choose a unique layerId`);
          }
          if (!hasExplicitLayerId) {
            layerId = allocateUniqueSafeId(existingLayerIds, layerId);
          }
        }
        let resolvedJointConstraints = rawOpts.jointConstraints;
        if (existingChar?.jointConstraints) {
          if (rawOpts.jointConstraints === undefined) {
            resolvedJointConstraints = existingChar.jointConstraints;
          } else {
            if (!isPlainObject(rawOpts.jointConstraints)) {
              throw new Error('options.jointConstraints must be a plain object and cannot clear existing human constraints');
            }
            const allowedConstraintKeys = new Set(['minAngle', 'maxAngle', 'twistLimit', 'rule']);
            const intersected = JSON.parse(JSON.stringify(existingChar.jointConstraints));
            for (const bone of Object.getOwnPropertyNames(rawOpts.jointConstraints)) {
              if (!Object.hasOwn(existingChar.jointConstraints, bone)) {
                throw new Error(`Unknown bone "${bone}" in options.jointConstraints`);
              }
              const optC = rawOpts.jointConstraints[bone];
              if (optC === undefined) continue;
              if (!isPlainObject(optC)) {
                throw new Error(`options.jointConstraints.${bone} must be a plain object`);
              }
              for (const k of Object.getOwnPropertyNames(optC)) {
                if (!allowedConstraintKeys.has(k)) {
                  throw new Error(`Unknown key "${k}" in options.jointConstraints.${bone}`);
                }
              }
              const oldC = existingChar.jointConstraints[bone];
              if (optC.rule !== undefined && (typeof optC.rule !== 'string' || optC.rule.normalize('NFC').trim() !== oldC.rule)) {
                throw new Error(`options.jointConstraints.${bone}.rule cannot modify human constraint rule "${oldC.rule}"`);
              }
              let effMin = oldC.minAngle;
              if (optC.minAngle !== undefined) {
                if (typeof optC.minAngle !== 'number' || !Number.isFinite(optC.minAngle)) {
                  throw new Error(`options.jointConstraints.${bone}.minAngle must be a finite number`);
                }
                if (optC.minAngle < oldC.minAngle) {
                  throw new Error(`options.jointConstraints.${bone}.minAngle (${optC.minAngle}) loosens human constraint (${oldC.minAngle})`);
                }
                effMin = optC.minAngle;
              }
              let effMax = oldC.maxAngle;
              if (optC.maxAngle !== undefined) {
                if (typeof optC.maxAngle !== 'number' || !Number.isFinite(optC.maxAngle)) {
                  throw new Error(`options.jointConstraints.${bone}.maxAngle must be a finite number`);
                }
                if (optC.maxAngle > oldC.maxAngle) {
                  throw new Error(`options.jointConstraints.${bone}.maxAngle (${optC.maxAngle}) loosens human constraint (${oldC.maxAngle})`);
                }
                effMax = optC.maxAngle;
              }
              if (effMin > effMax) {
                throw new Error(`options.jointConstraints.${bone} interval [${effMin}, ${effMax}] is empty`);
              }
              let effTwist = oldC.twistLimit;
              if (optC.twistLimit !== undefined) {
                if (typeof optC.twistLimit !== 'number' || !Number.isFinite(optC.twistLimit) || optC.twistLimit < 0) {
                  throw new Error(`options.jointConstraints.${bone}.twistLimit must be a non-negative finite number`);
                }
                if (optC.twistLimit > oldC.twistLimit) {
                  throw new Error(`options.jointConstraints.${bone}.twistLimit (${optC.twistLimit}) loosens human constraint (${oldC.twistLimit})`);
                }
                effTwist = optC.twistLimit;
              }
              intersected[bone] = { minAngle: effMin, maxAngle: effMax, twistLimit: effTwist, rule: oldC.rule };
            }
            resolvedJointConstraints = intersected;
          }
        }
        const retargetOpts = {
          ...rawOpts,
          rigId,
          layerId,
          fps: a.fps,
          ...(resolvedJointConstraints !== undefined ? { jointConstraints: resolvedJointConstraints } : {}),
          ...(a.mapping !== undefined ? { mapping: a.mapping } : {}),
        };
        const retargetDoc = retargetPoseStreamToMotion({
          fps: a.fps,
          frames: a.landmarkFrames,
          ...(rawOpts.sourceRef !== undefined ? { sourceRef: rawOpts.sourceRef } : {}),
        }, retargetOpts);
        const retargetChar = retargetDoc.characters[0];
        const retargetLayer = retargetChar.layers[0];
        const diagnostics = retargetDoc[FOOT_LOCK_DIAGNOSTICS_SYMBOL] || [];

        const shouldEnableMotion = !(current.seq > 0 && !current.enabled);
        let patchBody;
        let preservedExistingRetargetSource = false;
        if (existingChar) {
          const charPatch = {
            rigId: existingChar.rigId,
            layers: [...existingChar.layers, retargetLayer],
          };
          if (existingChar.retargetSource === null) {
            charPatch.retargetSource = retargetChar.retargetSource;
          } else {
            preservedExistingRetargetSource = true;
          }
          patchBody = {
            ...(shouldEnableMotion ? { enabled: true } : {}),
            characters: [charPatch],
          };
        } else {
          patchBody = {
            ...(shouldEnableMotion ? { enabled: true } : {}),
            characters: [retargetChar],
          };
        }
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const data = await studioRequest('PATCH', '/api/motion', patchBody, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ...data,
              retargetedLayerId: retargetLayer.id,
              keyframeCount: retargetLayer.keyframes.length,
              footLockDiagnosticCount: diagnostics.length,
              preservedExistingRetargetSource,
            }, null, 2),
          }],
        };
      }

      case 'studio_camera_apply_match_move': {
        const currentRes = await studioRequest('GET', '/api/camera');
        const current = currentRes.camera;
        const existingCamIds = new Set(current.cameras.map((c) => normNfcId(c.id)));
        const hasExplicitCamId = a.cameraId !== undefined;
        let cameraId;
        if (hasExplicitCamId) {
          cameraId = normNfcId(a.cameraId);
          if (!cameraId) throw new Error('cameraId must be a non-empty string');
          if (existingCamIds.has(cameraId)) {
            throw new Error(`Camera "${cameraId}" already exists; choose a new cameraId to preserve existing camera data`);
          }
        } else {
          cameraId = allocateUniqueSafeId(existingCamIds, 'cam_matchmove');
        }
        const exportOpts = { cameraId };
        if (a.width !== undefined) exportOpts.width = a.width;
        if (a.height !== undefined) exportOpts.height = a.height;
        if (a.focalMm !== undefined) exportOpts.focalMm = a.focalMm;
        if (a.fovDeg !== undefined) exportOpts.fovDeg = a.fovDeg;
        if (a.aspectRatio !== undefined) exportOpts.aspectRatio = a.aspectRatio;
        if (a.projection !== undefined) exportOpts.projection = a.projection;
        if (a.name !== undefined) exportOpts.cameraName = a.name;

        const exportedDoc = exportMatchMoveToCameraSidecar(a.trackResult, exportOpts);
        const exportedCam = exportedDoc.cameras[0];
        const seqToMatch = a.expectedSeq !== undefined ? a.expectedSeq : current.seq;
        const shouldEnableCamera = !(current.seq > 0 && !current.enabled);
        const data = await studioRequest('PATCH', '/api/camera', {
          ...(shouldEnableCamera ? { enabled: true } : {}),
          cameras: [...current.cameras, exportedCam],
        }, {
          headers: { 'If-Match': formatIfMatch(seqToMatch) },
        });
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ...data,
              appliedCameraId: exportedCam.id,
              keyframeCount: exportedCam.keyframes.length,
            }, null, 2),
          }],
        };
      }

      default: {
        const err = new Error(`Unknown MCP tool "${name}"`);
        err.code = -32601;
        throw err;
      }
    }
  }

  async function readResource(uri) {
    switch (uri) {
      case 'fremion://scene':
        return await studioRequest('GET', '/api/scene');
      case 'fremion://collab/state':
        return await studioRequest('GET', '/api/collab/state');
      case 'fremion://collab/annotations':
        return await studioRequest('GET', '/api/collab/annotations');
      case 'fremion://collab/proposals':
        return await studioRequest('GET', '/api/collab/proposals');
      case 'fremion://assets':
        return await studioRequest('GET', '/api/assets');
      case 'fremion://board':
        return await studioRequest('GET', '/api/board');
      case 'fremion://projects':
        return await studioRequest('GET', '/api/projects');
      case 'fremion://character-motion':
        return await studioRequest('GET', '/api/motion');
      case 'fremion://compositor':
        return await studioRequest('GET', '/api/compositor');
      case 'fremion://graph':
        return await studioRequest('GET', '/api/graph');
      default: {
        const err = new Error(`Unknown resource URI "${uri}"`);
        err.code = -32002;
        throw err;
      }
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const isNotification = msg.id === undefined;
    const { id, method, params = {} } = msg;

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      initialized = true;
      return null;
    }

    try {
      if (method === 'initialize') {
        initialized = true;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: MCP_SERVER_INFO,
          },
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: MCP_TOOLS,
          },
        };
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        const rawToolArgs = params?.arguments;
        if (
          rawToolArgs !== undefined
          && rawToolArgs !== null
          && (typeof rawToolArgs !== 'object' || Array.isArray(rawToolArgs))
        ) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'tools/call "arguments" must be an object' },
          };
        }
        const toolArgs = rawToolArgs ?? {};
        if (typeof toolName !== 'string' || !toolName) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'tools/call requires string "name"' },
          };
        }
        const toolDef = MCP_TOOLS.find((t) => t.name === toolName);
        if (!toolDef) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool "${toolName}"` },
          };
        }
        const validationErr = validateToolArgsAgainstSchema(toolArgs, toolDef.inputSchema, 'arguments');
        if (validationErr) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Invalid arguments for "${toolName}": ${validationErr}` },
          };
        }
        try {
          const result = await executeTool(toolName, toolArgs);
          return { jsonrpc: '2.0', id, result };
        } catch (toolErr) {
          if (toolErr?.code === -32602 || toolErr?.code === -32601) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: toolErr.code, message: String(toolErr.message || toolErr) },
            };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: String(toolErr?.message || toolErr) }],
              isError: true,
            },
          };
        }
      }

      if (method === 'resources/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: MCP_RESOURCES,
          },
        };
      }

      if (method === 'resources/read') {
        const uri = params?.uri;
        if (typeof uri !== 'string' || !uri) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'resources/read requires string "uri"' },
          };
        }
        const payload = await readResource(uri);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(payload, null, 2),
              },
            ],
          },
        };
      }

      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: Number.isInteger(err?.code) ? err.code : -32603,
          message: String(err?.message || err || 'Internal MCP server error'),
        },
      };
    }
  }

  return {
    get initialized() {
      return initialized;
    },
    handleMessage,
  };
}

export async function runMcpStdioServer(argv = process.argv.slice(2), io = {}) {
  const opts = parseMcpCliArgs(argv);
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;

  if (opts.help) {
    stderr.write(
      'Fremion Studio MCP Server\n' +
        'Usage: fremion mcp [--url <url>] [--agent-token <token>] [--workspace <dir>] [--registry <path>]\n',
    );
    return 0;
  }

  const dispatcher = createMcpDispatcher(opts);
  let rawBuffer = Buffer.alloc(0);
  let writeChain = Promise.resolve();
  let queue = Promise.resolve();

  function sendJsonLine(obj) {
    const line = `${JSON.stringify(obj)}\n`;
    writeChain = writeChain.then(() => new Promise((resolve, reject) => {
      stdout.write(line, 'utf8', (err) => (err ? reject(err) : resolve()));
    }));
    return writeChain;
  }

  function processIncomingChunk() {
    while (rawBuffer.length > 0) {
      // Trim leading whitespace/newlines for newline-delimited JSON
      let startIdx = 0;
      while (startIdx < rawBuffer.length && (rawBuffer[startIdx] === 0x20 || rawBuffer[startIdx] === 0x09 || rawBuffer[startIdx] === 0x0d || rawBuffer[startIdx] === 0x0a)) {
        startIdx++;
      }
      if (startIdx > 0) {
        rawBuffer = rawBuffer.subarray(startIdx);
      }
      if (rawBuffer.length === 0) break;

      // Support Content-Length framed JSON-RPC if received
      const headProbe = rawBuffer.subarray(0, 32).toString('ascii').toLowerCase();
      if (headProbe.startsWith('content-length:') || headProbe.startsWith('content-type:')) {
        const headerEnd = rawBuffer.indexOf('\r\n\r\n');
        const altHeaderEnd = headerEnd === -1 ? rawBuffer.indexOf('\n\n') : -1;
        const sepIdx = headerEnd !== -1 ? headerEnd : altHeaderEnd;
        const sepLen = headerEnd !== -1 ? 4 : 2;
        if (sepIdx === -1) break;
        const headerStr = rawBuffer.subarray(0, sepIdx).toString('ascii');
        const match = /content-length:\s*(\d+)/i.exec(headerStr);
        if (!match) {
          rawBuffer = rawBuffer.subarray(sepIdx + sepLen);
          continue;
        }
        const contentLen = Number(match[1]);
        const bodyStart = sepIdx + sepLen;
        if (rawBuffer.length < bodyStart + contentLen) break;
        const jsonBytes = rawBuffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        rawBuffer = rawBuffer.subarray(bodyStart + contentLen);
        enqueueRawMessage(jsonBytes);
        continue;
      }

      // Standard MCP newline-delimited JSON-RPC
      const nlIdx = rawBuffer.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = rawBuffer.subarray(0, nlIdx).toString('utf8').trim();
      rawBuffer = rawBuffer.subarray(nlIdx + 1);
      if (line) {
        enqueueRawMessage(line);
      }
    }
  }

  function enqueueRawMessage(rawText) {
    queue = queue.then(async () => {
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch (err) {
        await sendJsonLine({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` },
        });
        return;
      }
      const response = await dispatcher.handleMessage(msg);
      if (response !== null && response !== undefined) {
        await sendJsonLine(response);
      }
    }).catch((err) => {
      stderr.write(`[fremion-mcp] Error processing message: ${err?.stack || err}\n`);
    });
  }

  await new Promise((resolve) => {
    stdin.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      rawBuffer = Buffer.concat([rawBuffer, buf]);
      processIncomingChunk();
    });
    stdin.once('end', async () => {
      const trailing = rawBuffer.toString('utf8').trim();
      rawBuffer = Buffer.alloc(0);
      if (trailing && !/^(?:content-length|content-type):/i.test(trailing)) {
        enqueueRawMessage(trailing);
      }
      await queue;
      await writeChain.catch(() => {});
      resolve();
    });
    stdin.once('error', async () => {
      await queue;
      resolve();
    });
  });

  return 0;
}

const isEntrypoint = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  runMcpStdioServer(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = Number.isInteger(code) ? code : 0;
    },
    (err) => {
      process.stderr.write(`Error: ${err?.message || err}\n`);
      process.exitCode = 1;
    },
  );
}
