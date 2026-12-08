{{/*
A hardened Deployment. Values used:
  image.repository, image.tag (defaults to appVersion), replicas, port,
  env (map), resources, probes.path (HTTP health path, default /healthz)
*/}}
{{- define "breakdesk.deployment" -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "breakdesk.name" . }}
  labels: {{- include "breakdesk.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicas | default 1 }}
  selector:
    matchLabels: {{- include "breakdesk.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels: {{- include "breakdesk.labels" . | nindent 8 }}
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        seccompProfile: { type: RuntimeDefault }
      containers:
        - name: {{ include "breakdesk.name" . }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          ports:
            - name: http
              containerPort: {{ .Values.port }}
          {{- with .Values.env }}
          env:
            {{- range $k, $v := . }}
            - name: {{ $k }}
              value: {{ $v | quote }}
            {{- end }}
          {{- end }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: [ALL] }
          readinessProbe:
            httpGet: { path: {{ .Values.probes.path | default "/healthz" }}, port: http }
          livenessProbe:
            httpGet: { path: {{ .Values.probes.path | default "/healthz" }}, port: http }
            initialDelaySeconds: 10
          {{- with .Values.resources }}
          resources: {{- toYaml . | nindent 12 }}
          {{- end }}
{{- end -}}
