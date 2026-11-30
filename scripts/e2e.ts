import ExcelJS from "exceljs";
import { handleUpload, processReply, closeEvent, deleteEvent, decideAlert } from "../lib/agent";
import { flushOutbox } from "../lib/email";
import { buildState } from "../lib/state";
import { q } from "../lib/db";

async function main() {
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet("Guests");
  [["guest_id","name","email","vip"],
   ["G001","Asha Rao","asha@example.com","No"],
   ["G002","Bilal Khan","bilal@example.com","No"],
   ["G003","Chitra Iyer","chitra@example.com","Yes"],
   ["G004","Dev Kapoor","dev@example.com","Yes"],
   ["G005","Esha Joshi","esha@example.com","No"]].forEach(r => g.addRow(r));
  const e = wb.addWorksheet("Event");
  [["event_id","event_name","venue_capacity","host_email","reminder_gap_minutes","rsvp_window_minutes"],
   ["EV-T1","E2E Test Dinner",4,"host@example.com",2,10]].forEach(r => e.addRow(r));
  const buf = Buffer.from(await wb.xlsx.writeBuffer());

  await deleteEvent("EV-T1");
  const up = await handleUpload(buf, "e2e.xlsx");
  console.log("UPLOAD", up.ok, up.guestCount, up.errors);

  const say = async (id: string, t: string) => {
    const r = await processReply("EV-T1", id, t);
    console.log(`REPLY ${id}: "${t}" => ${JSON.stringify(r.reading)}`);
  };
  await say("G001", "Yes! Coming with my wife, she's veg.");
  await say("G002", "Maybe, depends on work");
  await say("G002", "Yes, just me. I'm vegetarian.");
  await say("G003", "Count me in, bringing 2 friends. One of us has a nut allergy.");
  await say("G005", "Please stop emailing me.");

  await q(`UPDATE events SET close_at=$2 WHERE event_id=$1`, ["EV-T1", Date.now() - 1000]);
  console.log("CLOSE", await closeEvent("EV-T1"));
  await say("G001", "Sorry, just realised we are 4 of us now");

  const s = await buildState();
  const ev = s.events.find(x => x.event.event_id === "EV-T1")!;
  console.log("\nFINAL BODY:\n" + ev.event.final_body);
  console.log("\nGUESTS:", ev.guests.map(x => `${x.guest_id} ${x.status} seats=${x.seats} plus=${x.plus_ones}`).join("\n        "));
  console.log("\nALERTS:", s.alerts.filter(a => a.event_id === "EV-T1").map(a => `${a.id} ${a.type} [${a.status}] ${a.title}`).join("\n        "));
  console.log("\nMESSAGES:", s.messages.filter(m => m.event_id === "EV-T1").map(m => `${m.direction} ${m.kind} -> ${m.to_addr ?? m.from_addr} | ${m.subject}`).join("\n         "));

  const la = s.alerts.find(a => a.event_id === "EV-T1" && a.type === "late_reply");
  if (la) console.log("\nDECIDE late reply:", await decideAlert(la.id, "accept"));

  const fl = await flushOutbox(60000);
  console.log("\nFLUSH", fl);
  const out = await q(`SELECT delivery, count(*)::int n FROM messages WHERE event_id='EV-T1' AND direction='out' GROUP BY delivery`);
  console.log("DELIVERY", JSON.stringify(out));
  const notes = await q<{delivery_note:string}>(`SELECT DISTINCT delivery_note FROM messages WHERE event_id='EV-T1' AND delivery='failed'`);
  console.log("FAIL NOTES", JSON.stringify(notes));
  await deleteEvent("EV-T1");
}
main().catch(e => { console.error("E2E FAILED", e); process.exit(1); });
