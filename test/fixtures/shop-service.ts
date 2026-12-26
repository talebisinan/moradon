import type { ServiceFactory } from "shm-transport";
import { shmService } from "../../src/shm/index.ts";
import { shop } from "./shop.ts";

const createService: ServiceFactory = () => shmService(shop);
export default createService;
