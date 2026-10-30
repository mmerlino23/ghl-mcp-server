import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { catalog, getOperation, type Operation } from "../catalog.js";
import { executeOperation, type ParamValues } from "../api.js";
import { CONFIRM_DESTRUCTIVE, requireLocationId } from "../config.js";
import { jsonResult, text, type ToolText } from "../format.js";

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

const locationArg = z.string().optional().describe("Sub-account (location) id. Defaults to GHL_LOCATION_ID.");
const customFields = z
  .array(z.object({ id: z.string().describe("Custom field id (see ghl_list_custom_fields)"), value: z.unknown() }).passthrough())
  .optional()
  .describe("Custom field values: [{id, value}] (or {key, field_value} per the spec)");

interface CallArgs {
  path?: ParamValues;
  query?: ParamValues;
  body?: unknown;
}

/** Resolve an operation id at registration; returns undefined (and logs) when the active catalog set lacks it. */
function op(id: string): Operation | undefined {
  const found = getOperation(id);
  if (!found) console.error(`[ghl] catalog "${catalog.set}" has no operation ${id}; the matching typed tool is disabled (ghl_execute_operation still works).`);
  return found;
}

async function call(operation: Operation, args: CallArgs, signal: AbortSignal, label?: string): Promise<ToolText> {
  const result = await executeOperation({ op: operation, pathParams: args.path, queryParams: args.query, body: args.body, signal });
  return jsonResult(result.data, label ?? `${operation.method} ${operation.path} -> HTTP ${result.status}`);
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function registerCuratedTools(server: McpServer): void {
  // ---------------- Contacts ----------------

  const searchContacts = op("contacts.search-contacts-advanced");
  if (searchContacts)
    server.registerTool(
      "ghl_search_contacts",
      {
        title: "Search contacts",
        description: `Search contacts in a location. Plain text query matches name, email, phone. For structured filtering pass "filters" (HighLevel advanced search syntax, e.g. [{"field":"tags","operator":"eq","value":"lead"}]) and "sort". Returns contacts plus total; page through with page.`,
        inputSchema: z.strictObject({
          query: z.string().optional().describe("Free-text search (name, email, phone)"),
          filters: z.array(z.unknown()).optional().describe("Advanced filters array per HighLevel search docs"),
          sort: z.array(z.unknown()).optional().describe('e.g. [{"field":"dateAdded","direction":"desc"}]'),
          page: z.number().int().min(1).default(1),
          page_limit: z.number().int().min(1).max(100).default(20),
          location_id: locationArg
        }),
        annotations: RO
      },
      async ({ query, filters, sort, page, page_limit, location_id }, ctx) =>
        call(searchContacts, { body: stripUndefined({ locationId: requireLocationId(location_id), query, filters, sort, page, pageLimit: page_limit }) }, ctx.mcpReq.signal)
    );

  const getContact = op("contacts.get-contact");
  if (getContact)
    server.registerTool(
      "ghl_get_contact",
      {
        title: "Get contact",
        description: "Fetch one contact by id, including tags, custom fields, DND settings, and assigned user.",
        inputSchema: z.strictObject({ contact_id: z.string().min(1) }),
        annotations: RO
      },
      async ({ contact_id }, ctx) => call(getContact, { path: { contactId: contact_id } }, ctx.mcpReq.signal)
    );

  const upsertContact = op("contacts.upsert-contact");
  const createContact = op("contacts.create-contact");
  if (upsertContact && createContact)
    server.registerTool(
      "ghl_create_contact",
      {
        title: "Create or upsert contact",
        description: `Create a contact. By default uses upsert (matches on email/phone and updates instead of duplicating). Set upsert=false to force a new record (fails on duplicates when the location disallows them). Returns the contact with its id.`,
        inputSchema: z.strictObject({
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          email: z.string().optional(),
          phone: z.string().optional().describe("E.164 preferred, e.g. +18135551234"),
          company_name: z.string().optional(),
          address1: z.string().optional(),
          city: z.string().optional(),
          state: z.string().optional(),
          postal_code: z.string().optional(),
          country: z.string().optional().describe("ISO-2, e.g. US"),
          website: z.string().optional(),
          timezone: z.string().optional().describe("IANA tz, e.g. America/New_York"),
          source: z.string().optional().describe("Lead source label"),
          tags: z.array(z.string()).optional(),
          assigned_to: z.string().optional().describe("User id"),
          custom_fields: customFields,
          upsert: z.boolean().default(true),
          location_id: locationArg
        }),
        annotations: WRITE
      },
      async (a, ctx) => {
        const body = stripUndefined({
          locationId: requireLocationId(a.location_id),
          firstName: a.first_name,
          lastName: a.last_name,
          email: a.email,
          phone: a.phone,
          companyName: a.company_name,
          address1: a.address1,
          city: a.city,
          state: a.state,
          postalCode: a.postal_code,
          country: a.country,
          website: a.website,
          timezone: a.timezone,
          source: a.source,
          tags: a.tags,
          assignedTo: a.assigned_to,
          customFields: a.custom_fields
        });
        return call(a.upsert ? upsertContact : createContact, { body }, ctx.mcpReq.signal);
      }
    );

  const updateContact = op("contacts.update-contact");
  if (updateContact)
    server.registerTool(
      "ghl_update_contact",
      {
        title: "Update contact",
        description: "Update fields on an existing contact. Only the fields you pass change. Note: passing tags replaces the tag list; use ghl_add_contact_tags to add.",
        inputSchema: z.strictObject({
          contact_id: z.string().min(1),
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          email: z.string().optional(),
          phone: z.string().optional(),
          address1: z.string().optional(),
          city: z.string().optional(),
          state: z.string().optional(),
          postal_code: z.string().optional(),
          country: z.string().optional(),
          website: z.string().optional(),
          timezone: z.string().optional(),
          source: z.string().optional(),
          dnd: z.boolean().optional().describe("Do-not-disturb all channels"),
          tags: z.array(z.string()).optional().describe("Replaces the full tag list"),
          assigned_to: z.string().optional(),
          custom_fields: customFields
        }),
        annotations: WRITE
      },
      async (a, ctx) => {
        const body = stripUndefined({
          firstName: a.first_name,
          lastName: a.last_name,
          email: a.email,
          phone: a.phone,
          address1: a.address1,
          city: a.city,
          state: a.state,
          postalCode: a.postal_code,
          country: a.country,
          website: a.website,
          timezone: a.timezone,
          source: a.source,
          dnd: a.dnd,
          tags: a.tags,
          assignedTo: a.assigned_to,
          customFields: a.custom_fields
        });
        return call(updateContact, { path: { contactId: a.contact_id }, body }, ctx.mcpReq.signal);
      }
    );

  const addTags = op("contacts.add-tags");
  if (addTags)
    server.registerTool(
      "ghl_add_contact_tags",
      {
        title: "Add tags to contact",
        description: "Add one or more tags to a contact (creates the tag in the location if new). Existing tags are kept.",
        inputSchema: z.strictObject({ contact_id: z.string().min(1), tags: z.array(z.string().min(1)).min(1) }),
        annotations: WRITE
      },
      async ({ contact_id, tags }, ctx) => call(addTags, { path: { contactId: contact_id }, body: { tags } }, ctx.mcpReq.signal)
    );

  const removeTags = op("contacts.remove-tags");
  if (removeTags)
    server.registerTool(
      "ghl_remove_contact_tags",
      {
        title: "Remove tags from contact",
        description: "Remove tags from a contact. Destructive: requires confirm=true.",
        inputSchema: z.strictObject({ contact_id: z.string().min(1), tags: z.array(z.string().min(1)).min(1), confirm: z.boolean().default(false) }),
        annotations: DESTRUCTIVE
      },
      async ({ contact_id, tags, confirm }, ctx) => {
        if (CONFIRM_DESTRUCTIVE && !confirm) return text(`Would remove tags ${JSON.stringify(tags)} from contact ${contact_id}. Nothing sent; re-run with confirm=true once approved.`, true);
        return call(removeTags, { path: { contactId: contact_id }, body: { tags } }, ctx.mcpReq.signal);
      }
    );

  const getNotes = op("contacts.get-all-notes");
  if (getNotes)
    server.registerTool(
      "ghl_get_contact_notes",
      { title: "Get contact notes", description: "List all notes on a contact.", inputSchema: z.strictObject({ contact_id: z.string().min(1) }), annotations: RO },
      async ({ contact_id }, ctx) => call(getNotes, { path: { contactId: contact_id } }, ctx.mcpReq.signal)
    );

  const createNote = op("contacts.create-note");
  if (createNote)
    server.registerTool(
      "ghl_add_contact_note",
      {
        title: "Add contact note",
        description: "Add a note to a contact's timeline.",
        inputSchema: z.strictObject({ contact_id: z.string().min(1), body: z.string().min(1).describe("Note text"), user_id: z.string().optional().describe("Author user id") }),
        annotations: WRITE
      },
      async ({ contact_id, body, user_id }, ctx) => call(createNote, { path: { contactId: contact_id }, body: stripUndefined({ body, userId: user_id }) }, ctx.mcpReq.signal)
    );

  const getTasks = op("contacts.get-all-tasks");
  if (getTasks)
    server.registerTool(
      "ghl_get_contact_tasks",
      { title: "Get contact tasks", description: "List tasks attached to a contact.", inputSchema: z.strictObject({ contact_id: z.string().min(1) }), annotations: RO },
      async ({ contact_id }, ctx) => call(getTasks, { path: { contactId: contact_id } }, ctx.mcpReq.signal)
    );

  const createTask = op("contacts.create-task");
  if (createTask)
    server.registerTool(
      "ghl_create_contact_task",
      {
        title: "Create contact task",
        description: "Create a task on a contact with a due date and optional assignee.",
        inputSchema: z.strictObject({
          contact_id: z.string().min(1),
          title: z.string().min(1),
          due_date: z.string().describe("ISO 8601 datetime, e.g. 2026-11-03T15:00:00Z"),
          body: z.string().optional(),
          assigned_to: z.string().optional().describe("User id"),
          completed: z.boolean().default(false)
        }),
        annotations: WRITE
      },
      async ({ contact_id, title, due_date, body, assigned_to, completed }, ctx) =>
        call(createTask, { path: { contactId: contact_id }, body: stripUndefined({ title, dueDate: due_date, body, assignedTo: assigned_to, completed }) }, ctx.mcpReq.signal)
    );

  const addToWorkflow = op("contacts.add-contact-to-workflow");
  if (addToWorkflow)
    server.registerTool(
      "ghl_add_contact_to_workflow",
      {
        title: "Add contact to workflow",
        description: "Enroll a contact in a workflow (automation). Get workflow ids from ghl_list_workflows.",
        inputSchema: z.strictObject({ contact_id: z.string().min(1), workflow_id: z.string().min(1), event_start_time: z.string().optional().describe("ISO datetime to start the workflow at") }),
        annotations: WRITE
      },
      async ({ contact_id, workflow_id, event_start_time }, ctx) =>
        call(addToWorkflow, { path: { contactId: contact_id, workflowId: workflow_id }, body: stripUndefined({ eventStartTime: event_start_time }) }, ctx.mcpReq.signal)
    );

  // ---------------- Conversations ----------------

  const searchConversations = op("conversations.search-conversation");
  if (searchConversations)
    server.registerTool(
      "ghl_search_conversations",
      {
        title: "Search conversations",
        description: "Find conversations (inbox threads) in a location. Filter by contact, assignee, status, or text. Returns conversation ids for ghl_get_messages.",
        inputSchema: z.strictObject({
          contact_id: z.string().optional(),
          query: z.string().optional().describe("Text search"),
          assigned_to: z.string().optional().describe("User id"),
          status: z.enum(["all", "read", "unread", "starred", "recents"]).optional(),
          last_message_type: z.string().optional().describe("e.g. TYPE_SMS, TYPE_EMAIL, TYPE_CALL"),
          limit: z.number().int().min(1).max(100).default(20),
          start_after_date: z.number().optional().describe("Epoch ms cursor for the next page"),
          location_id: locationArg
        }),
        annotations: RO
      },
      async (a, ctx) =>
        call(
          searchConversations,
          { query: stripUndefined({ locationId: requireLocationId(a.location_id), contactId: a.contact_id, query: a.query, assignedTo: a.assigned_to, status: a.status, lastMessageType: a.last_message_type, limit: a.limit, startAfterDate: a.start_after_date }) },
          ctx.mcpReq.signal
        )
    );

  const getMessages = op("conversations.get-messages");
  if (getMessages)
    server.registerTool(
      "ghl_get_messages",
      {
        title: "Get conversation messages",
        description: "Read messages in a conversation, newest first. Page with last_message_id.",
        inputSchema: z.strictObject({
          conversation_id: z.string().min(1),
          limit: z.number().int().min(1).max(100).default(20),
          last_message_id: z.string().optional().describe("Cursor from the previous page"),
          type: z.string().optional().describe("Filter: TYPE_SMS, TYPE_EMAIL, TYPE_CALL, ...")
        }),
        annotations: RO
      },
      async ({ conversation_id, limit, last_message_id, type }, ctx) =>
        call(getMessages, { path: { conversationId: conversation_id }, query: stripUndefined({ limit, lastMessageId: last_message_id, type }) }, ctx.mcpReq.signal)
    );

  const sendMessage = op("conversations.send-a-new-message");
  if (sendMessage)
    server.registerTool(
      "ghl_send_message",
      {
        title: "Send message to contact",
        description: `Send an SMS, Email, WhatsApp, or other channel message to a contact through HighLevel. This reaches a real person: confirm with the user before calling. For Email pass subject and html (or message). Optional scheduled_timestamp (epoch seconds) schedules instead of sending now.`,
        inputSchema: z.strictObject({
          contact_id: z.string().min(1),
          type: z.enum(["SMS", "Email", "WhatsApp", "IG", "FB", "Custom", "Live_Chat"]),
          message: z.string().optional().describe("Plain-text body (SMS text, or email text fallback)"),
          subject: z.string().optional().describe("Email subject"),
          html: z.string().optional().describe("Email HTML body"),
          email_from: z.string().optional(),
          email_to: z.string().optional(),
          from_number: z.string().optional(),
          to_number: z.string().optional(),
          attachments: z.array(z.string()).optional().describe("Public URLs"),
          template_id: z.string().optional(),
          scheduled_timestamp: z.number().optional().describe("Epoch seconds to schedule the send"),
          conversation_provider_id: z.string().optional()
        }),
        annotations: WRITE
      },
      async (a, ctx) =>
        call(
          sendMessage,
          {
            body: stripUndefined({
              type: a.type,
              contactId: a.contact_id,
              message: a.message,
              subject: a.subject,
              html: a.html,
              emailFrom: a.email_from,
              emailTo: a.email_to,
              fromNumber: a.from_number,
              toNumber: a.to_number,
              attachments: a.attachments,
              templateId: a.template_id,
              scheduledTimestamp: a.scheduled_timestamp,
              conversationProviderId: a.conversation_provider_id
            })
          },
          ctx.mcpReq.signal
        )
    );

  // ---------------- Calendars ----------------

  const listCalendars = op("calendars.get-calendars");
  if (listCalendars)
    server.registerTool(
      "ghl_list_calendars",
      { title: "List calendars", description: "List calendars in a location with their ids, slugs, and settings.", inputSchema: z.strictObject({ group_id: z.string().optional(), location_id: locationArg }), annotations: RO },
      async ({ group_id, location_id }, ctx) => call(listCalendars, { query: stripUndefined({ locationId: requireLocationId(location_id), groupId: group_id }) }, ctx.mcpReq.signal)
    );

  const freeSlots = op("calendars.get-slots");
  if (freeSlots)
    server.registerTool(
      "ghl_get_free_slots",
      {
        title: "Get calendar free slots",
        description: "Available booking slots for a calendar between two dates. Dates are epoch milliseconds.",
        inputSchema: z.strictObject({
          calendar_id: z.string().min(1),
          start_date: z.number().describe("Epoch ms"),
          end_date: z.number().describe("Epoch ms"),
          timezone: z.string().optional().describe("IANA tz for the returned slots"),
          user_id: z.string().optional()
        }),
        annotations: RO
      },
      async ({ calendar_id, start_date, end_date, timezone, user_id }, ctx) =>
        call(freeSlots, { path: { calendarId: calendar_id }, query: stripUndefined({ startDate: start_date, endDate: end_date, timezone, userId: user_id }) }, ctx.mcpReq.signal)
    );

  const listEvents = op("calendars.get-calendar-events");
  if (listEvents)
    server.registerTool(
      "ghl_list_calendar_events",
      {
        title: "List calendar events",
        description: "Appointments/events in a time window for a location, optionally one calendar, user, or group. Times are epoch milliseconds.",
        inputSchema: z.strictObject({
          start_time: z.number().describe("Epoch ms"),
          end_time: z.number().describe("Epoch ms"),
          calendar_id: z.string().optional(),
          user_id: z.string().optional(),
          group_id: z.string().optional(),
          location_id: locationArg
        }),
        annotations: RO
      },
      async ({ start_time, end_time, calendar_id, user_id, group_id, location_id }, ctx) =>
        call(listEvents, { query: stripUndefined({ locationId: requireLocationId(location_id), startTime: start_time, endTime: end_time, calendarId: calendar_id, userId: user_id, groupId: group_id }) }, ctx.mcpReq.signal)
    );

  const contactAppointments = op("contacts.get-appointments-for-contact");
  if (contactAppointments)
    server.registerTool(
      "ghl_get_contact_appointments",
      { title: "Get contact appointments", description: "All appointments booked for a contact.", inputSchema: z.strictObject({ contact_id: z.string().min(1) }), annotations: RO },
      async ({ contact_id }, ctx) => call(contactAppointments, { path: { contactId: contact_id } }, ctx.mcpReq.signal)
    );

  const createAppointment = op("calendars.create-appointment");
  if (createAppointment)
    server.registerTool(
      "ghl_create_appointment",
      {
        title: "Create appointment",
        description: "Book an appointment on a calendar for a contact. start_time/end_time are ISO 8601 with offset, e.g. 2026-11-03T10:00:00-05:00. Set ignore_free_slot_validation=true to force-book outside availability.",
        inputSchema: z.strictObject({
          calendar_id: z.string().min(1),
          contact_id: z.string().min(1),
          start_time: z.string().min(1),
          end_time: z.string().optional(),
          title: z.string().optional(),
          assigned_user_id: z.string().optional(),
          appointment_status: z.enum(["new", "confirmed", "cancelled", "showed", "noshow", "invalid"]).optional(),
          meeting_location_type: z.enum(["custom", "zoom", "gmeet", "phone", "address", "ms_teams", "google"]).optional(),
          address: z.string().optional(),
          description: z.string().optional(),
          to_notify: z.boolean().optional().describe("Send confirmation notifications"),
          ignore_free_slot_validation: z.boolean().optional(),
          location_id: locationArg
        }),
        annotations: WRITE
      },
      async (a, ctx) =>
        call(
          createAppointment,
          {
            body: stripUndefined({
              calendarId: a.calendar_id,
              locationId: requireLocationId(a.location_id),
              contactId: a.contact_id,
              startTime: a.start_time,
              endTime: a.end_time,
              title: a.title,
              assignedUserId: a.assigned_user_id,
              appointmentStatus: a.appointment_status,
              meetingLocationType: a.meeting_location_type,
              address: a.address,
              description: a.description,
              toNotify: a.to_notify,
              ignoreFreeSlotValidation: a.ignore_free_slot_validation
            })
          },
          ctx.mcpReq.signal
        )
    );

  // ---------------- Opportunities ----------------

  const pipelines = op("opportunities.get-pipelines");
  if (pipelines)
    server.registerTool(
      "ghl_list_pipelines",
      { title: "List pipelines", description: "Pipelines and their stages (ids needed to create or move opportunities).", inputSchema: z.strictObject({ location_id: locationArg }), annotations: RO },
      async ({ location_id }, ctx) => call(pipelines, { query: { locationId: requireLocationId(location_id) } }, ctx.mcpReq.signal)
    );

  const searchOpps = op("opportunities.search-opportunity");
  if (searchOpps)
    server.registerTool(
      "ghl_search_opportunities",
      {
        title: "Search opportunities",
        description: "Search deals/opportunities by pipeline, stage, status, contact, assignee, or text. Paginate with page.",
        inputSchema: z.strictObject({
          query: z.string().optional(),
          pipeline_id: z.string().optional(),
          pipeline_stage_id: z.string().optional(),
          contact_id: z.string().optional(),
          assigned_to: z.string().optional(),
          status: z.enum(["open", "won", "lost", "abandoned", "all"]).optional(),
          page: z.number().int().min(1).default(1),
          limit: z.number().int().min(1).max(100).default(20),
          location_id: locationArg
        }),
        annotations: RO
      },
      async (a, ctx) =>
        call(
          searchOpps,
          { query: stripUndefined({ location_id: requireLocationId(a.location_id), q: a.query, pipeline_id: a.pipeline_id, pipeline_stage_id: a.pipeline_stage_id, contact_id: a.contact_id, assigned_to: a.assigned_to, status: a.status, page: a.page, limit: a.limit }) },
          ctx.mcpReq.signal
        )
    );

  const createOpp = op("opportunities.create-opportunity");
  if (createOpp)
    server.registerTool(
      "ghl_create_opportunity",
      {
        title: "Create opportunity",
        description: "Create a deal in a pipeline for a contact.",
        inputSchema: z.strictObject({
          pipeline_id: z.string().min(1),
          contact_id: z.string().min(1),
          name: z.string().min(1),
          pipeline_stage_id: z.string().optional(),
          status: z.enum(["open", "won", "lost", "abandoned"]).default("open"),
          monetary_value: z.number().optional(),
          assigned_to: z.string().optional(),
          custom_fields: customFields,
          location_id: locationArg
        }),
        annotations: WRITE
      },
      async (a, ctx) =>
        call(
          createOpp,
          { body: stripUndefined({ pipelineId: a.pipeline_id, locationId: requireLocationId(a.location_id), contactId: a.contact_id, name: a.name, pipelineStageId: a.pipeline_stage_id, status: a.status, monetaryValue: a.monetary_value, assignedTo: a.assigned_to, customFields: a.custom_fields }) },
          ctx.mcpReq.signal
        )
    );

  const updateOpp = op("opportunities.update-opportunity");
  if (updateOpp)
    server.registerTool(
      "ghl_update_opportunity",
      {
        title: "Update opportunity",
        description: "Update a deal: move stage, change value, rename, reassign, set status.",
        inputSchema: z.strictObject({
          opportunity_id: z.string().min(1),
          name: z.string().optional(),
          pipeline_id: z.string().optional(),
          pipeline_stage_id: z.string().optional(),
          status: z.enum(["open", "won", "lost", "abandoned"]).optional(),
          monetary_value: z.number().optional(),
          assigned_to: z.string().optional(),
          custom_fields: customFields
        }),
        annotations: WRITE
      },
      async (a, ctx) =>
        call(
          updateOpp,
          { path: { id: a.opportunity_id }, body: stripUndefined({ name: a.name, pipelineId: a.pipeline_id, pipelineStageId: a.pipeline_stage_id, status: a.status, monetaryValue: a.monetary_value, assignedTo: a.assigned_to, customFields: a.custom_fields }) },
          ctx.mcpReq.signal
        )
    );

  // ---------------- Location setup data ----------------

  const getLocation = op("locations.get-location");
  if (getLocation)
    server.registerTool(
      "ghl_get_location",
      { title: "Get location", description: "Sub-account details: name, address, timezone, settings, social links.", inputSchema: z.strictObject({ location_id: locationArg }), annotations: RO },
      async ({ location_id }, ctx) => call(getLocation, { path: { locationId: requireLocationId(location_id) } }, ctx.mcpReq.signal)
    );

  const listTags = op("locations.get-location-tags");
  if (listTags)
    server.registerTool(
      "ghl_list_tags",
      { title: "List tags", description: "All tags defined in a location.", inputSchema: z.strictObject({ location_id: locationArg }), annotations: RO },
      async ({ location_id }, ctx) => call(listTags, { path: { locationId: requireLocationId(location_id) } }, ctx.mcpReq.signal)
    );

  const listCustomFields = op("locations.get-custom-fields");
  if (listCustomFields)
    server.registerTool(
      "ghl_list_custom_fields",
      {
        title: "List custom fields",
        description: "Custom field definitions (ids, keys, types) for contacts or opportunities in a location.",
        inputSchema: z.strictObject({ model: z.enum(["contact", "opportunity", "all"]).default("all"), location_id: locationArg }),
        annotations: RO
      },
      async ({ model, location_id }, ctx) => call(listCustomFields, { path: { locationId: requireLocationId(location_id) }, query: { model } }, ctx.mcpReq.signal)
    );

  const listUsers = op("users.get-user-by-location");
  if (listUsers)
    server.registerTool(
      "ghl_list_users",
      { title: "List users", description: "Team members in a location (ids needed for assignedTo).", inputSchema: z.strictObject({ location_id: locationArg }), annotations: RO },
      async ({ location_id }, ctx) => call(listUsers, { query: { locationId: requireLocationId(location_id) } }, ctx.mcpReq.signal)
    );

  const listWorkflows = op("workflows.get-workflow");
  if (listWorkflows)
    server.registerTool(
      "ghl_list_workflows",
      { title: "List workflows", description: "Workflows (automations) in a location with ids and status.", inputSchema: z.strictObject({ location_id: locationArg }), annotations: RO },
      async ({ location_id }, ctx) => call(listWorkflows, { query: { locationId: requireLocationId(location_id) } }, ctx.mcpReq.signal)
    );
}
