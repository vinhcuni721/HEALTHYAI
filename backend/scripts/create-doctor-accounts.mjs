import "dotenv/config";
import mongoose from "mongoose";
import { connectDB } from "../config/db.js";
import { Doctor } from "../models/Doctor.js";
import {
  DEFAULT_DOCTOR_PASSWORD,
  isExcludedDoctorAccountName,
  mergeMissingDoctorAccount,
} from "../utils/doctorAccount.js";

const hasCompleteAccount = (account = {}) =>
  Boolean(account.username && account.email && account.tempPassword);

const run = async () => {
  await connectDB();

  const doctors = await Doctor.find({}).sort({ fullName: 1 });
  let updated = 0;
  let skippedExcluded = 0;
  let alreadyReady = 0;
  const touchedAccounts = [];

  for (const [index, doctor] of doctors.entries()) {
    if (isExcludedDoctorAccountName(doctor.fullName)) {
      skippedExcluded += 1;
      continue;
    }

    if (hasCompleteAccount(doctor.account)) {
      alreadyReady += 1;
      continue;
    }

    const nextAccount = mergeMissingDoctorAccount(doctor, index);
    doctor.account = nextAccount;
    await doctor.save();
    updated += 1;
    touchedAccounts.push({
      doctor: doctor.fullName,
      username: nextAccount.username,
      email: nextAccount.email,
    });
  }

  console.log(`Doctor accounts updated: ${updated}`);
  console.log(`Doctor accounts already ready: ${alreadyReady}`);
  console.log(`Doctors skipped by request: ${skippedExcluded}`);
  if (touchedAccounts.length) {
    console.table(touchedAccounts);
    console.log(`Default password for newly created accounts: ${DEFAULT_DOCTOR_PASSWORD}`);
  }
};

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
