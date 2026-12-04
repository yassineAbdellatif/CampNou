const bearer = [{ bearerAuth: [] }];
const err = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});
const uuidParam = (name: string) => ({ name, in: "path", required: true, schema: { type: "string", format: "uuid" } });

export const openApiSpec = {
  openapi: "3.0.3",
  info: { title: "CampNou Pass API", version: "0.2.0" },
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Error: { type: "object", required: ["error"], properties: { error: { type: "string" } } },
      Event: {
        type: "object",
        required: ["id", "name", "startsAt", "stadium"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          startsAt: { type: "string", format: "date-time" },
          stadium: {
            type: "object",
            required: ["name", "city"],
            properties: { name: { type: "string" }, city: { type: "string" } },
          },
        },
      },
      Seat: {
        type: "object",
        required: ["seatId", "section", "status"],
        properties: {
          seatId: { type: "string" },
          section: { type: "string" },
          status: { type: "string", enum: ["AVAILABLE", "RESERVED", "SOLD"] },
        },
      },
      // v0.2.0 added the optional-for-clients "eventId" field (backward-compatible change).
      Reservation: {
        type: "object",
        required: ["reservationId", "userId", "seatId", "status", "expiresAt"],
        properties: {
          reservationId: { type: "string", format: "uuid" },
          eventId: { type: "string", format: "uuid" },
          userId: { type: "string", format: "uuid" },
          seatId: { type: "string", example: "A12" },
          status: { type: "string", example: "RESERVED" },
          expiresAt: { type: "string", format: "date-time" },
        },
      },
      Ticket: {
        type: "object",
        required: ["ticketId", "reservationId", "issuedAt"],
        properties: {
          ticketId: { type: "string", format: "uuid" },
          reservationId: { type: "string", format: "uuid" },
          issuedAt: { type: "string", format: "date-time" },
        },
      },
    },
  },
  paths: {
    "/events": {
      get: {
        summary: "List events",
        responses: {
          "200": {
            description: "Events",
            content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Event" } } } },
          },
        },
      },
    },
    "/events/{eventId}/seats": {
      get: {
        summary: "Seats of an event with availability",
        parameters: [uuidParam("eventId")],
        responses: {
          "200": {
            description: "Seats",
            content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Seat" } } } },
          },
          "404": err("Event not found"),
        },
      },
    },
    "/events/{eventId}/reservations": {
      post: {
        summary: "Reserve a seat (idempotent)",
        security: bearer,
        parameters: [
          uuidParam("eventId"),
          { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", maxLength: 128 } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["seatId"], properties: { seatId: { type: "string", example: "A12" } } },
            },
          },
        },
        responses: {
          "201": {
            description: "Reserved",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Reservation" } } },
          },
          "401": err("Not authenticated"),
          "404": err("Event or seat not found"),
          "409": err("Seat already reserved or sold"),
          "422": err("Missing fields or invalid Idempotency-Key"),
        },
      },
    },
    "/reservations/{reservationId}": {
      delete: {
        summary: "Cancel own reservation",
        security: bearer,
        parameters: [uuidParam("reservationId")],
        responses: { "204": { description: "Cancelled" }, "401": err("Not authenticated"), "403": err("Not the owner"), "404": err("Not found"), "409": err("Not cancellable") },
      },
    },
    "/reservations/{reservationId}/purchase": {
      post: {
        summary: "Purchase a reservation and create a ticket (retry-safe)",
        security: bearer,
        parameters: [uuidParam("reservationId")],
        responses: {
          "201": { description: "Ticket created", content: { "application/json": { schema: { $ref: "#/components/schemas/Ticket" } } } },
          "200": { description: "Already purchased; existing ticket returned" },
          "401": err("Not authenticated"),
          "403": err("Not the owner"),
          "404": err("Not found"),
          "409": err("Expired or cancelled"),
        },
      },
    },
    "/users/me/tickets": {
      get: { summary: "Tickets of the authenticated user", security: bearer, responses: { "200": { description: "Tickets" }, "401": err("Not authenticated") } },
    },
    "/admin/stadiums": {
      post: { summary: "Create a stadium with sections and seats (admin)", security: bearer, responses: { "201": { description: "Created" }, "403": err("Admin only"), "422": err("Invalid body") } },
    },
    "/admin/events": {
      post: { summary: "Create an event (admin)", security: bearer, responses: { "201": { description: "Created" }, "403": err("Admin only"), "422": err("Invalid body") } },
    },
    "/health/liveness": { get: { summary: "Liveness", responses: { "200": { description: "ok" } } } },
    "/health/readiness": { get: { summary: "Readiness", responses: { "200": { description: "ready" }, "503": { description: "DB down" } } } },
  },
};
