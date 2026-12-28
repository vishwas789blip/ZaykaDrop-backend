import mongoose from "mongoose";

const connectDB = async () => {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error("MONGO_URI is missing in environment");
  }
  await mongoose.connect(uri, {
    dbName: "ZaykaDrop",
  });
  console.log("connected to mongoose");
};

export default connectDB;
