import { firebaseVerifier } from "./auth";
import { createApp } from "./app";

const port = Number(process.env.PORT ?? 3000);
createApp(firebaseVerifier).listen(port, () => console.log(`API listening on ${port}`));
