import { MonitoringService } from '../src/monitoring/monitoring.service';

(MonitoringService.prototype as any).checkAnchor = async (): Promise<string[]> => [];
