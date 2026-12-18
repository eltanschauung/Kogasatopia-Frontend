defmodule KogasaFrontendWeb.Plugs.SafeStatic do
  @moduledoc false
  import Plug.Conn
  alias KogasaFrontend.PublicPath

  def init(opts), do: {opts, Plug.Static.init(opts)}

  def call(conn, {opts, static}) when conn.method in ["GET", "HEAD"] do
    at = opts |> Keyword.fetch!(:at) |> Plug.Router.Utils.split()
    {prefix, segments} = Enum.split(conn.path_info, length(at))
    only = Keyword.get(opts, :only, [])

    if prefix == at and segments != [] and (only == [] or hd(segments) in only) do
      root = root(Keyword.fetch!(opts, :from))
      relative = segments |> Enum.map(&URI.decode/1) |> Enum.join("/")

      extensions =
        [""] ++
          if(Keyword.get(opts, :gzip, false), do: [".gz"], else: []) ++
          if(Keyword.get(opts, :brotli, false), do: [".br"], else: [])

      if Enum.all?(extensions, &match?({:ok, _}, PublicPath.resolve(root, relative <> &1))) do
        conn
        |> cache_donation_image()
        |> Plug.Static.call(static)
      else
        conn |> send_resp(404, "Not Found") |> halt()
      end
    else
      Plug.Static.call(conn, static)
    end
  end

  def call(conn, {_opts, static}), do: Plug.Static.call(conn, static)

  defp cache_donation_image(%{path_info: ["images", "donate", file]} = conn) do
    if Path.extname(file) in ~w(.jpg .png .webp) do
      register_before_send(conn, fn
        %{status: status} = response when status in [200, 206, 304] ->
          put_resp_header(response, "cache-control", "public, max-age=604800")

        response ->
          response
      end)
    else
      conn
    end
  end

  defp cache_donation_image(conn), do: conn

  defp root(app) when is_atom(app), do: Application.app_dir(app, "priv/static")
  defp root(path) when is_binary(path), do: path
end
