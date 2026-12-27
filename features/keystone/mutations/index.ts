import { mergeSchemas } from "@graphql-tools/schema";
import type { GraphQLSchema } from 'graphql';
import { seatOperations, changeSeatBlock, prepareSeatBlock, settleSeatBlock } from './seatBlocks';
import { publishScreening } from './programme';
import redirectToInit from "./redirectToInit";

const graphql = String.raw;

export function extendGraphqlSchema(baseSchema: GraphQLSchema) {
  return mergeSchemas({
    schemas: [baseSchema],
    typeDefs: graphql`
      type OperationalSeat {
        id: ID!, label: String!, section: String!, row: String!, kind: String!, status: String!,
        group: [ID!]!, blockId: ID, reason: String, expiresAt: String
      }
      type SeatOperations {
        screeningId: ID!, cinemaId: ID!, title: String!, revision: Int!, seats: [OperationalSeat!]!,
        eventId: ID, outcome: String!, commandKey: String, pendingKey: String,
        pendingAction: String, pendingLabels: [String!], admitBefore: String
      }
      input SeatBlockChange {
        screeningId: ID!, cinemaId: ID!, revision: Int!, action: String!, key: String!, reason: String!,
        seats: [ID!]!, blocks: [ID!]!, minutes: Int
      }
      type Mutation {
        publishScreening(programme: String!): ID!
        prepareSeatBlock(input: SeatBlockChange!): SeatOperations!
        settleSeatBlock(screeningId: ID!, key: String!): SeatOperations!
        changeSeatBlock(input: SeatBlockChange!): SeatOperations!
      }
      type Query {
        seatOperations(screeningId: ID!): SeatOperations!
        redirectToInit: Boolean
      }
    `,
    resolvers: {
      Mutation: { publishScreening, prepareSeatBlock, settleSeatBlock, changeSeatBlock },
      Query: {
        seatOperations, redirectToInit,
      },
    },
  });
}