import amqp from "amqplib";
import { env } from "../config/env.js";
import { assertTopology } from "./topology.js";

let connection = null;
let connecting = null;

export async function getConnection() {
  if (connection) return connection;
  if (!connecting) {
    connecting = amqp
      .connect(env.rabbitmqUrl)
      .then(async (conn) => {
        conn.on("error", (error) => console.error("[amqp] connection error:", error.message));
        conn.on("close", () => {
          connection = null;
          connecting = null;
        });
        const channel = await conn.createChannel();
        await assertTopology(channel);
        await channel.close();
        connection = conn;
        return conn;
      })
      .catch((error) => {
        connecting = null;
        throw error;
      });
  }
  return connecting;
}

export async function closeConnection() {
  const conn = connection;
  connection = null;
  connecting = null;
  if (conn) await conn.close().catch(() => {});
}
